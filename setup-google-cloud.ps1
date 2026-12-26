param(
  [Parameter(Mandatory = $true)]
  [string]$ProjectId,
  [string]$Region = 'asia-southeast1'
)

$ErrorActionPreference = 'Continue'
$jobName = 'agoda-booking-sync'
$schedulerName = 'agoda-booking-sync-hourly'
$repositoryName = 'agoda-worker'
$runtimeAccountId = 'agoda-worker-runtime'
$schedulerAccountId = 'agoda-scheduler'
$secretNames = @(
  'firebase-database-url',
  'firebase-service-account',
  'agoda-imap-user',
  'agoda-imap-pass'
)

$gcloudCommand = Get-Command gcloud -ErrorAction SilentlyContinue
if ($gcloudCommand) {
  $gcloud = $gcloudCommand.Source
} else {
  $defaultGcloud = Join-Path $env:LOCALAPPDATA 'Google\Cloud SDK\google-cloud-sdk\bin\gcloud.cmd'
  if (Test-Path -LiteralPath $defaultGcloud) {
    $gcloud = $defaultGcloud
  } else {
    throw 'Google Cloud CLI (gcloud) was not found. Install it, open a new PowerShell window, and run gcloud auth login.'
  }
}

& $gcloud auth print-access-token 1>$null 2>$null
if ($LASTEXITCODE -ne 0) { throw 'Google Cloud CLI is not authenticated. Run gcloud auth login first.' }

& $gcloud config set project $ProjectId
if ($LASTEXITCODE -ne 0) { throw 'Could not select the requested Google Cloud project.' }

& $gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com cloudscheduler.googleapis.com secretmanager.googleapis.com --project $ProjectId
if ($LASTEXITCODE -ne 0) { throw 'Could not enable the required Google Cloud APIs.' }

& $gcloud artifacts repositories describe $repositoryName --project $ProjectId --location $Region 1>$null 2>$null
if ($LASTEXITCODE -ne 0) {
  & $gcloud artifacts repositories create $repositoryName --project $ProjectId --repository-format docker --location $Region
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the Artifact Registry repository.' }
}

foreach ($secretName in $secretNames) {
  & $gcloud secrets describe $secretName --project $ProjectId 1>$null 2>$null
  if ($LASTEXITCODE -ne 0) { throw "Secret '$secretName' is missing. Create it in Secret Manager and add a version before continuing." }
}

foreach ($accountId in @($runtimeAccountId, $schedulerAccountId)) {
  & $gcloud iam service-accounts describe "$accountId@$ProjectId.iam.gserviceaccount.com" --project $ProjectId 1>$null 2>$null
  if ($LASTEXITCODE -ne 0) {
    & $gcloud iam service-accounts create $accountId --project $ProjectId
    if ($LASTEXITCODE -ne 0) { throw "Could not create service account '$accountId'." }
  }
}

$runtimeMember = "serviceAccount:$runtimeAccountId@$ProjectId.iam.gserviceaccount.com"
foreach ($secretName in $secretNames) {
  & $gcloud secrets add-iam-policy-binding $secretName --project $ProjectId --member $runtimeMember --role roles/secretmanager.secretAccessor
  if ($LASTEXITCODE -ne 0) { throw "Could not grant runtime access to secret '$secretName'." }
}

$projectNumber = (& $gcloud projects describe $ProjectId --format='value(projectNumber)').Trim()
if ($LASTEXITCODE -ne 0 -or -not $projectNumber) { throw 'Could not read the Google Cloud project number.' }
$cloudBuildAccount = "$projectNumber@cloudbuild.gserviceaccount.com"
& $gcloud artifacts repositories add-iam-policy-binding $repositoryName --project $ProjectId --location $Region --member "serviceAccount:$cloudBuildAccount" --role roles/artifactregistry.writer
if ($LASTEXITCODE -ne 0) { Write-Warning 'Could not grant Artifact Registry access to the standard Cloud Build account. If the image build fails, grant roles/artifactregistry.writer to the Cloud Build service account shown in the error.' }

$image = "${Region}-docker.pkg.dev/${ProjectId}/${repositoryName}/agoda-email-worker:latest"
$workerPath = Join-Path $PSScriptRoot 'agoda-worker'
& $gcloud builds submit --project $ProjectId --tag $image $workerPath
if ($LASTEXITCODE -ne 0) { throw 'Cloud Build failed to build or push the worker image.' }

& $gcloud run jobs deploy $jobName `
  --project $ProjectId `
  --region $Region `
  --image $image `
  --service-account "$runtimeAccountId@$ProjectId.iam.gserviceaccount.com" `
  --set-env-vars 'FIREBASE_SERVICE_ACCOUNT=/secrets/firebase/service-account.json,IMAP_HOST=imap.gmail.com,IMAP_MAILBOX=INBOX,LOOKBACK_DAYS=7,REQUIRE_DKIM=true' `
  --set-secrets '/secrets/firebase/service-account.json=firebase-service-account:latest,FIREBASE_DATABASE_URL=firebase-database-url:latest,IMAP_USER=agoda-imap-user:latest,IMAP_PASS=agoda-imap-pass:latest' `
  --max-retries 1 `
  --task-timeout 10m
if ($LASTEXITCODE -ne 0) { throw 'Could not deploy the Cloud Run Job.' }

$schedulerMember = "serviceAccount:$schedulerAccountId@$ProjectId.iam.gserviceaccount.com"
& $gcloud run jobs add-iam-policy-binding $jobName --project $ProjectId --region $Region --member $schedulerMember --role roles/run.invoker
if ($LASTEXITCODE -ne 0) { throw 'Could not grant the Scheduler service account permission to run the Cloud Run Job.' }

$roleId = 'agodaExecutionReader'
$role = "projects/$ProjectId/roles/$roleId"
& $gcloud iam roles describe $roleId --project $ProjectId 1>$null 2>$null
if ($LASTEXITCODE -ne 0) {
  & $gcloud iam roles create $roleId --project $ProjectId --title 'Agoda execution status' --permissions run.executions.get --stage GA
  if ($LASTEXITCODE -ne 0) { throw 'Could not create the job status role.' }
}
& $gcloud run jobs add-iam-policy-binding $jobName --project $ProjectId --region $Region --member $schedulerMember --role $role
if ($LASTEXITCODE -ne 0) { throw 'Could not grant access to Agoda execution status.' }

& $gcloud run deploy agoda-refresh `
  --project $ProjectId `
  --region $Region `
  --image $image `
  --service-account "$schedulerAccountId@$ProjectId.iam.gserviceaccount.com" `
  --command node `
  --args refresh-service.js `
  --set-env-vars "GCP_PROJECT_ID=$ProjectId,GCP_REGION=$Region,JOB_NAME=$jobName" `
  --timeout 180s `
  --memory 512Mi `
  --allow-unauthenticated
if ($LASTEXITCODE -ne 0) { throw 'Could not deploy the authenticated Agoda refresh endpoint.' }

$uri = "https://run.googleapis.com/v2/projects/$ProjectId/locations/$Region/jobs/${jobName}:run"
$schedulerAccountEmail = "$schedulerAccountId@$ProjectId.iam.gserviceaccount.com"
& $gcloud scheduler jobs describe $schedulerName --project $ProjectId --location $Region 1>$null 2>$null
if ($LASTEXITCODE -eq 0) {
  & $gcloud scheduler jobs update http $schedulerName `
    --project $ProjectId `
    --location $Region `
    --schedule '17 * * * *' `
    --time-zone 'Asia/Bangkok' `
    --uri $uri `
    --http-method POST `
    --message-body '{}' `
    --update-headers 'Content-Type=application/json' `
    --oauth-service-account-email $schedulerAccountEmail `
    --oauth-token-scope 'https://www.googleapis.com/auth/cloud-platform'
} else {
  & $gcloud scheduler jobs create http $schedulerName `
    --project $ProjectId `
    --location $Region `
    --schedule '17 * * * *' `
    --time-zone 'Asia/Bangkok' `
    --uri $uri `
    --http-method POST `
    --message-body '{}' `
    --headers 'Content-Type=application/json' `
    --oauth-service-account-email $schedulerAccountEmail `
    --oauth-token-scope 'https://www.googleapis.com/auth/cloud-platform'
}
if ($LASTEXITCODE -ne 0) { throw 'Could not create or update the Cloud Scheduler job.' }

Write-Host "Setup complete. Run once with: gcloud run jobs execute $jobName --project $ProjectId --region $Region --wait"
Write-Host "Schedule: minute 17 of every hour, Asia/Bangkok."
