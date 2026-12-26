import { ROOMS, LABELS, ROOM_TYPE_ALIASES, SUBJECT_PATTERNS } from './config.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ALL_LABELS = Object.values(LABELS).flat().map((l) => l.toLowerCase());

/** หาค่าหลังป้ายหัวข้อ รองรับทั้ง "ป้าย: ค่า" และ "ป้าย" แล้วค่าอยู่บรรทัดถัดไป */
function field(lines, labels) {
  for (const label of labels) {
    // ต้องมี ":" / แท็บ / ช่องว่าง 2 ตัว หรือจบบรรทัด กันจับ "Check-in instructions"
    const re = new RegExp(`^${esc(label)}(?:\\s*\\([^)]*\\))?(?:\\s*[:：]\\s*|\\t+|\\s{2,}|$)(.*)$`, 'i');
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(re);
      if (!m) continue;
      if (m[1].trim()) return m[1].trim();
      const next = lines[i + 1] ?? '';
      if (next && !ALL_LABELS.includes(next.replace(/[:：]$/, '').toLowerCase())) return next;
    }
  }
  return '';
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Match only room names configured for this property. */
function knownRoomType(text) {
  return ROOM_TYPE_ALIASES.find(([pattern]) => pattern.test(text))?.[1] ?? '';
}

/** Agoda's bilingual amended-confirmation table can put the room value after several column headings. */
function roomTypeFromEmail(lines, rawType) {
  // Only the booked room column is authoritative. Never search the request notes.
  const booked = value => value.split(/(?:special\s*requests?|guest\s*requests?|bed\s*preference|remarks?|requests?\s*:|คำขอพิเศษ|หมายเหตุ)/i, 1)[0];
  const direct = knownRoomType(booked(rawType));
  if (direct) return direct;

  const heading = lines.findIndex(line => /^(?:room\s*type\b|ประเภทห้อง)/i.test(line));
  if (heading < 0) return '';
  const table = booked(lines.slice(heading, heading + 12).join(' '));
  const row = table.match(/\bOccupancy\b(.{0,350}?)\s+\d+\s+\d+\s*Adults?\b/i);
  if (row) return knownRoomType(row[1]);
  // Single-line labels without a colon or a second space.
  return knownRoomType(booked(lines[heading]).replace(/^(?:room\s*type|ประเภทห้อง)\s*[:：]?\s*/i, ''));
}

/** Extract a date placed after an inline bilingual label, as in Agoda's amended confirmation emails. */
function dateAfterLabel(text, labels) {
  const datePattern = '(20\\d{2}-\\d{2}-\\d{2}|\\d{1,2}[\\s-]+[A-Za-z]{3,9}[\\s,-]+20\\d{2}|[A-Za-z]{3,9}\\.?\\s+\\d{1,2},?\\s+20\\d{2})';
  for (const label of labels) {
    const re = new RegExp(`(?:^|\\s)${esc(label)}(?:\\s*\\([^)]*\\))?[^\\d]{0,100}?(${datePattern})`, 'i');
    const match = text.match(re);
    if (match) return parseDate(match[1]);
  }
  return '';
}

/** Read bilingual values placed between inline table headings. */
function valueBetweenLabels(text, startLabels, stopLabels) {
  const normalized = text.replace(/\s+/g, ' ');
  for (const label of startLabels) {
    const startPattern = new RegExp(`(?:^|\\s)${esc(label)}(?=\\s|[:：])`, 'i');
    const startMatch = startPattern.exec(normalized);
    if (!startMatch) continue;

    const valueStart = startMatch.index + startMatch[0].length;
    const remaining = normalized.slice(valueStart);
    const stopPositions = stopLabels
      .map((stopLabel) => new RegExp(`(?:^|\\s)${esc(stopLabel)}(?=\\s|[:：])`, 'i').exec(remaining)?.index)
      .filter((position) => position != null);
    const valueEnd = stopPositions.length ? Math.min(...stopPositions) : remaining.length;
    return remaining.slice(0, valueEnd).trim();
  }
  return '';
}

/** คืน YYYY-MM-DD หรือ '' (ไม่เดารูปแบบ 01/02/2027 เพราะสลับวัน/เดือนได้) */
export function parseDate(text) {
  let y, m, d, x;
  if ((x = text.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/))) [, y, m, d] = x.map(Number);
  else if ((x = text.match(/\b(\d{1,2})[\s-]+([A-Za-z]{3,9})[\s,-]+(20\d{2})\b/))) {
    d = +x[1]; m = MONTHS.indexOf(x[2].slice(0, 3).toLowerCase()) + 1; y = +x[3];
  } else if ((x = text.match(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(20\d{2})\b/))) {
    m = MONTHS.indexOf(x[1].slice(0, 3).toLowerCase()) + 1; d = +x[2]; y = +x[3];
  } else return '';
  const date = new Date(Date.UTC(y, m - 1, d));
  // กันวันที่ไม่มีจริง เช่น 31 ก.พ.
  return date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? date.toISOString().slice(0, 10) : '';
}

const toInt = (s) => Number(s.match(/\d+/)?.[0] ?? 0);

/** Return a supported Agoda booking event type, or null for invoices and other unrelated messages. */
export function classifyAgodaSubject(subject = '') {
  return ['cancel', 'modify', 'new'].find((action) => SUBJECT_PATTERNS[action].test(subject)) ?? null;
}

/** แปลงอีเมลเป็นเหตุการณ์ { action, externalBookingId, ... } หรือ throw ถ้าข้อมูลไม่พอ */
export function parseAgodaEmail({ subject = '', text = '' }) {
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\u00a0/g, ' ').replace(/^[\s*>|]+|[\s*|]+$/g, '')).filter(Boolean);

  const action = classifyAgodaSubject(subject);
  if (!action) throw new Error(`จำแนกประเภทอีเมลไม่ได้: "${subject}"`);

  const externalBookingId =
    field(lines, LABELS.bookingId).match(/\d{6,}/)?.[0] ??
    subject.match(/Booking\s*(?:ID|No\.?|Number)?\s*[:#]?\s*(\d{6,})/i)?.[1];
  if (!externalBookingId) throw new Error('ไม่พบ Booking ID');

  // การยกเลิกต้องการแค่รหัสจอง
  if (action === 'cancel') return { action, externalBookingId };

  const rawType = field(lines, LABELS.roomType);
  const type = roomTypeFromEmail(lines, rawType);
  const fullText = lines.join(' ');
  // Agoda flattens bilingual columns into "Superior Room King 2 4 Adults, 2 Children 7,8 0".
  const table = fullText.match(/(?:No\.\s*of Rooms|Number of Rooms|จำนวนห้องพัก)\s+.{0,70}?Occupancy\b(.{0,350})/i);
  const row = table?.[1].match(/\s(\d+)\s+(\d+)\s*Adults?\b(?:\s*,?\s*(\d+)\s*Child(?:ren)?\b)?/i);
  if (table && !row && !toInt(field(lines, LABELS.roomCount))) {
    throw new Error('Cannot determine room count in Agoda occupancy table');
  }
  const roomCount = row ? Number(row[1]) : toInt(field(lines, LABELS.roomCount)) || 1;
  if (!roomCount || roomCount > Object.values(ROOMS).flat().length) throw new Error('Invalid room count');
  const checkin = parseDate(field(lines, LABELS.checkin)) || dateAfterLabel(fullText, LABELS.checkin);
  const checkout = parseDate(field(lines, LABELS.checkout)) || dateAfterLabel(fullText, LABELS.checkout);
  if (!type) throw new Error(`ไม่รู้จักประเภทห้อง: "${rawType}"`);
  if (!checkin || !checkout || checkin >= checkout) throw new Error('วันเช็คอิน/เช็คเอาท์ไม่ถูกต้อง');

  const inlineFirst = valueBetweenLabels(fullText, LABELS.firstName,
    [...LABELS.lastName, 'Country of Residence'])
    .replace(/^(?:ชื่อลูกค้า|ชื่อผู้เข้าพัก)\s*/u, '');
  const inlineLast = valueBetweenLabels(fullText, LABELS.lastName,
    ['Country of Residence', ...LABELS.checkin, ...LABELS.checkout])
    .replace(/^(?:นามสกุลลูกค้า|นามสกุล)\s*/u, '');
  const fullName = field(lines, LABELS.name) ||
    `${field(lines, LABELS.firstName) || inlineFirst} ${field(lines, LABELS.lastName) || inlineLast}`.trim();
  const totalText = field(lines, LABELS.total);
  // รับยอดเงินเฉพาะที่ระบุสกุลบาท กันเอายอดสกุลอื่นมาบันทึกเป็นบาท
  const amount = /THB|฿|บาท/i.test(totalText) ? totalText.replace(/,/g, '').match(/\d+(\.\d+)?/)?.[0] : null;

  return {
    action, externalBookingId, type, checkin, checkout,
    name: fullName || `Agoda ${externalBookingId}`,
    phone: field(lines, LABELS.phone).replace(/[^\d+]/g, ''),
    guests: row ? Number(row[2]) + Number(row[3] || 0) :
      toInt(field(lines, LABELS.adults)) + toInt(field(lines, LABELS.children)) || 2,
    roomCount,
    extrabed: toInt(field(lines, LABELS.extrabed)), // เก็บเป็น "จำนวนเตียง"
    total: amount ? Number(amount) : null,
  };
}
