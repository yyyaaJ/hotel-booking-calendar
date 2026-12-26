import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { simpleParser } from 'mailparser';
import { ImapFlow } from 'imapflow';
import { initializeApp, cert } from 'firebase-admin/app';
import { getDatabase } from 'firebase-admin/database';
import { classifyAgodaSubject, parseAgodaEmail } from './parser.js';
import { applyEvent } from './booking.js';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const env = process.env;

async function readEmail(source) {
  const mail = await simpleParser(source);
  const subject = mail.subject ?? '';
  const text = mail.text ?? '';
  const contentHash = sha(`${subject}\n${text.replace(/\s+/g, ' ').trim()}`);
  return {
    mail, subject, text, contentHash,
    providerMessageId: mail.messageId ?? '',
    messageKey: sha(mail.messageId || contentHash), // ใช้เป็น key ของ RTDB ได้ (ไม่มี . # $ [ ])
    eventAt: (mail.date ?? new Date()).getTime(),
  };
}

/** กันอีเมลปลอมมาสั่งจอง/ยกเลิก: โดเมนผู้ส่ง + DKIM ที่ผู้ให้บริการเมลเราตรวจแล้ว */
function isTrusted({ mail }) {
  const from = mail.from?.value?.[0]?.address?.toLowerCase() ?? '';
  if (!/[@.]agoda\.com$/.test(from)) return false;
  if (env.REQUIRE_DKIM === 'false') return true;
  // header บนสุดคือของเซิร์ฟเวอร์ผู้รับ ส่วนที่อยู่ล่างกว่าอาจปลอมมาได้
  const auth = mail.headerLines.find((h) => h.key === 'authentication-results')?.line ?? '';
  return /dkim=pass[^;]*header\.[id]=@?([\w-]+\.)*agoda\.com\b/i.test(auth);
}

async function processEmail(db, source, context) {
  const email = await readEmail(source);
  if (!isTrusted(email)) {
    // Avoid leaking email subjects or booking identifiers into public Actions logs.
    console.warn('ข้ามอีเมลที่ไม่ผ่านการตรวจผู้ส่ง Agoda');
    return;
  }

  const logRef = db.ref(`email_logs/${email.messageKey}`);
  const previous = (await logRef.get()).val();
  // Older versions logged a cancellation as a duplicate during phone-ID migration.
  // Retry only the original authenticated message, with the same booking and payload.
  const repairCancel = previous?.parseStatus === 'ok' && previous.action === 'cancel'
    && previous.outcome === 'ignored_duplicate' && previous.contentHash === email.contentHash
    && previous.receivedAt === email.eventAt && classifyAgodaSubject(email.subject) === 'cancel';
  if (previous?.parseStatus === 'ignored' || (previous?.parseStatus === 'ok' && !repairCancel)) return;

  const log = {
    providerMessageId: email.providerMessageId,
    contentHash: email.contentHash,
    receivedAt: email.eventAt,
  };

  // Agoda also sends invoices and marketing messages; only booking lifecycle emails are relevant.
  if (!classifyAgodaSubject(email.subject)) {
    await logRef.set({ ...log, parseStatus: 'ignored', action: 'ignored', reason: 'not_a_booking_event' });
    console.info('ข้ามอีเมล Agoda ที่ไม่ใช่การยืนยัน/แก้ไข/ยกเลิกการจอง');
    return;
  }

  let event;
  try {
    event = parseAgodaEmail(email);
  } catch (err) {
    // ไม่บันทึกเป็น ok จะได้ลองใหม่หลังแก้ parser
    await logRef.set({ ...log, parseStatus: 'failed', action: 'unknown', error: err.message });
    console.error('อ่านอีเมลไม่ได้:', err.message);
    return;
  }
  Object.assign(event, { eventAt: email.eventAt, contentHash: email.contentHash });
  if (repairCancel && previous.externalBookingId !== event.externalBookingId) return;

  // transaction ที่ /bookings: เช็คว่าง + จอง เป็นขั้นตอนเดียว ถ้ามีคนเขียนแทรก จะคำนวณใหม่
  let result;
  const tx = await db.ref('bookings').transaction((current) => {
    if (repairCancel && current) {
      const matches = Object.values(current).filter(b => String(b.externalBookingId) === event.externalBookingId);
      if (!matches.length || matches.some(b => b.lastEmailAt !== email.eventAt ||
          b.lastContentHash !== email.contentHash)) return;
    }
    const out = applyEvent(current, event, context);
    result = out.result;
    return out.bookings; // รอบแรกอาจเป็น null ห้าม return undefined (จะยกเลิก transaction)
  }, undefined, false);
  if (!tx.committed && repairCancel) return;
  if (!tx.committed) throw new Error('transaction ไม่สำเร็จ');

  // ถ้าโปรแกรมล่มก่อนถึงตรงนี้ รอบหน้าทำซ้ำได้อย่างปลอดภัย
  const updates = {
    [`agoda_index/${event.externalBookingId}`]: result.bookingId,
    [`email_logs/${email.messageKey}`]: {
      ...log, parseStatus: 'ok', action: event.action,
      externalBookingId: event.externalBookingId, outcome: result.outcome,
    },
  };
  await db.ref().update(updates);
  // Booking IDs are private; keep the operational result without printing identifiers.
  console.log(`${event.action} -> ${result.outcome}`);
}

async function runOnce(db) {
  const holidays = (await db.ref('holidays').get()).val() ?? {};

  const client = new ImapFlow({
    host: env.IMAP_HOST, port: 993, secure: true, logger: false,
    auth: { user: env.IMAP_USER, pass: env.IMAP_PASS },
  });
  await client.connect();
  const sources = [];
  const lock = await client.getMailboxLock(env.IMAP_MAILBOX || 'INBOX');
  try {
    // ดูย้อนหลังทุกฉบับ (อ่านแล้วก็ดู) เพราะ email_logs กันการทำซ้ำให้อยู่แล้ว
    const since = new Date(Date.now() - Number(env.LOOKBACK_DAYS || 7) * 864e5);
    const uids = await client.search({ since, from: 'agoda.com' }, { uid: true });
    console.info(`Mailbox scan complete: ${uids?.length ?? 0} Agoda email(s) found in ${env.IMAP_MAILBOX || 'INBOX'}.`);
    if (uids?.length) {
      for await (const msg of client.fetch(uids, { source: true }, { uid: true })) sources.push(msg.source);
    }
  } finally {
    lock.release();
    await client.logout();
  }

  // ประมวลผลตามเวลาส่ง ทีละฉบับ (new -> modify -> cancel)
  const dated = await Promise.all(sources.map(async (s) => ({ s, at: (await readEmail(s)).eventAt })));
  for (const { s } of dated.sort((a, b) => a.at - b.at)) {
    try {
      await processEmail(db, s, { holidays });
    } catch (err) {
      console.error('ประมวลผลล้มเหลว จะลองใหม่รอบหน้า:', err.message);
    }
  }
}

async function main() {
  // โหมดทดสอบ parser กับไฟล์ .eml จริง โดยไม่แตะฐานข้อมูล
  const i = process.argv.indexOf('--parse');
  if (i > -1) {
    console.log(parseAgodaEmail(await readEmail(await readFile(process.argv[i + 1]))));
    return;
  }

  const databaseHost = new URL(env.FIREBASE_DATABASE_URL).host;
  console.info(`Firebase database host: ${databaseHost}`);
  initializeApp({
    credential: cert(JSON.parse(await readFile(env.FIREBASE_SERVICE_ACCOUNT, 'utf8'))),
    databaseURL: env.FIREBASE_DATABASE_URL,
  });
  const db = getDatabase();
  db.ref('bookings').on('value', () => {}); // อุ่น cache ให้ transaction

  const once = process.argv.includes('--once');
  do {
    try {
      await runOnce(db);
    } catch (err) {
      console.error('รอบนี้ล้มเหลว:', err.message);
      if (once) process.exitCode = 1;
    }
    if (!once) await new Promise((r) => setTimeout(r, Number(env.POLL_SECONDS || 120) * 1000));
  } while (!once);
  await db.app.delete();
}

await main();
