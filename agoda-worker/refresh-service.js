import { createServer } from 'node:http';
import { initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const projectId = process.env.GCP_PROJECT_ID;
const region = process.env.GCP_REGION || 'asia-southeast1';
const jobName = process.env.JOB_NAME || 'agoda-booking-sync';
if (!projectId) throw new Error('GCP_PROJECT_ID is required');

initializeApp({ projectId });

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json; charset=utf-8',
};

function reply(res, status, body) {
  res.writeHead(status, corsHeaders);
  res.end(JSON.stringify(body));
}

async function googleAccessToken() {
  const response = await fetch(
    'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
    { headers: { 'Metadata-Flavor': 'Google' } },
  );
  if (!response.ok) throw new Error('Could not get Cloud Run service identity token');
  return (await response.json()).access_token;
}

async function startAndWaitForJob() {
  const token = await googleAccessToken();
  const base = `https://run.googleapis.com/v2/projects/${projectId}/locations/${region}/jobs/${jobName}`;
  const started = await fetch(`${base}:run`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  const operation = await started.json().catch(() => ({}));
  if (!started.ok) throw new Error(`Cloud Run rejected the scan (${started.status})`);
  // The job invoker can start an execution. Read its status using the
  // execution permission scoped to this job, without project-wide operations access.
  const execution = operation.metadata?.name ?? operation.response?.name;
  const pending = { started: true, completed: false };
  if (operation.error) throw new Error('The Gmail scan failed');
  if (operation.done) return { started: true, completed: true };
  const prefix = `projects/${projectId}/locations/${region}/jobs/${jobName}/executions/`;
  if (!execution?.startsWith(prefix)) return pending;

  const deadline = Date.now() + 115_000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    let status;
    try {
      const check = await fetch(`https://run.googleapis.com/v2/${execution}`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000),
      });
      if (check.status === 404 || check.status >= 500) continue;
      if (!check.ok) {
        console.warn('Scan accepted, status unavailable', check.status);
        return pending;
      }
      status = await check.json();
    } catch {
      console.warn('Scan accepted, status request interrupted');
      return pending;
    }
    const completed = status.conditions?.find(c => c.type === 'Completed');
    if (completed?.state === 'CONDITION_FAILED' || status.cancelledCount > 0) {
      throw new Error('The Gmail scan did not complete successfully');
    }
    if (completed?.state === 'CONDITION_SUCCEEDED') return { started: true, completed: true };
  }
  return pending;
}

createServer(async (req, res) => {
  if (req.method === 'OPTIONS') return reply(res, 204, {});
  if (req.method !== 'POST' || new URL(req.url, 'http://localhost').pathname !== '/refresh') {
    return reply(res, 404, { error: 'Not found' });
  }

  const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
  if (!match) return reply(res, 401, { error: 'Sign in is required' });
  try {
    await getAuth().verifyIdToken(match[1]);
    const result = await startAndWaitForJob();
    return reply(res, result.completed ? 200 : 202, { ok: true, ...result });
  } catch (err) {
    console.error('Agoda refresh request failed:', err.message);
    return reply(res, 502, { error: 'Could not complete the Agoda Gmail check' });
  }
}).listen(Number(process.env.PORT || 8080), '0.0.0.0');
