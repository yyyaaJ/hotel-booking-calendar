// ตรรกะล้วน ๆ (ไม่แตะ Firebase) เพื่อให้ทดสอบได้และรันซ้ำใน transaction ได้ปลอดภัย
import { ROOMS, RATES, AGODA_COLOR } from './config.js';

const normalizeRoomNumber = (value) => String(value ?? '').trim().replace(/^(?:room|ห้อง)\s*/i, '').trim();
const isIsoDate = (value) => {
  const dateText = String(value ?? '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText)) return false;
  const date = new Date(`${dateText}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === dateText;
};
const hasValidStay = (stay) => isIsoDate(stay?.checkin) && isIsoDate(stay?.checkout)
  && stay.checkin < stay.checkout;

/** ช่วง [checkin, checkout) ทับกันหรือไม่; วันไม่ถูกต้องจะไม่ถือว่าทับโดยตรง */
export const overlaps = (a, b) => hasValidStay(a) && hasValidStay(b)
  && a.checkin < b.checkout && a.checkout > b.checkin;

export function findRoom(bookings, type, stay, { closed = {}, ignoreIds = [], preferred } = {}) {
  const free = (room) => {
    const roomKey = normalizeRoomNumber(room);
    const isClosed = Object.entries(closed).some(([closedRoom, value]) =>
      Boolean(value) && normalizeRoomNumber(closedRoom) === roomKey);
    if (isClosed || !hasValidStay(stay)) return false;
    return !Object.entries(bookings).some(([id, booking]) => {
      if (ignoreIds.includes(id) || String(booking.status).toLowerCase() === 'cancelled') return false;
      if (normalizeRoomNumber(booking.room) !== roomKey) return false;
      // A same-room record with malformed dates is conservatively treated as occupied.
      return !hasValidStay(booking) || overlaps(stay, booking);
    });
  };
  const candidates = ROOMS[type] ?? [];
  if (preferred && free(preferred)) return preferred; // พยายามใช้ห้องเดิม
  return candidates.find(free) ?? '';
}

export function calcTotal(type, checkin, checkout, holidays = {}) {
  let sum = 0;
  for (const d = new Date(`${checkin}T00:00:00Z`); d.toISOString().slice(0, 10) < checkout; d.setUTCDate(d.getUTCDate() + 1)) {
    const peak = d.getUTCDay() === 5 || d.getUTCDay() === 6 || Boolean(holidays[d.toISOString().slice(0, 10)]);
    sum += RATES[type][peak ? 1 : 0];
  }
  return sum;
}

/**
 * รับ /bookings ปัจจุบัน + เหตุการณ์จากอีเมล คืน { bookings, result }
 * event.eventAt = เวลาของอีเมล (ms) ใช้กันอีเมลเก่ามาทีหลังแล้วเขียนทับ
 */
export function applyEvent(current, event, { holidays = {}, closed = {}, now = Date.now() } = {}) {
  const bookings = structuredClone(current ?? {});
  const { action, externalBookingId, eventAt } = event;
  const ext = String(externalBookingId ?? '').trim();
  if (!ext) throw new Error('Agoda booking ID is required');
  const externalMatches = Object.keys(bookings).filter((id) =>
    String(bookings[id].externalBookingId ?? '').trim() === ext).sort();
  // Older manually-entered Agoda reservations sometimes stored the Agoda ID in the phone field.
  // Use only an exact full digit match, and only as a fallback when no explicit ID match exists.
  const legacyPhoneMatches = externalMatches.length ? [] : Object.keys(bookings).filter((id) =>
    !String(bookings[id].externalBookingId ?? '').trim() &&
    String(bookings[id].phone ?? '').replace(/\D/g, '') === ext).sort();
  const mine = externalMatches.length ? externalMatches : legacyPhoneMatches;
  const bookingId = mine[0] ?? `agoda_${ext}`; // ID คงที่ = อีเมลซ้ำไม่มีทางสร้างรายการใหม่
  const done = (outcome, changed = true) => ({
    bookings: changed ? bookings : current,
    result: { outcome, bookingId, ids: mine.length ? mine : [bookingId] },
  });
  const stamp = (b) => ({ version: (b.version ?? 0) + 1, updatedAt: now, lastEmailAt: eventAt });

  // Compare against the saved history BEFORE migrating a phone-field ID.
  // Stamping the incoming email first makes it look like its own duplicate.
  if (mine.length) {
    const all = mine.map((id) => bookings[id]);
    if (all.every((b) => b.status === 'cancelled')) return done('ignored_already_cancelled', false);
    if (all.some((b) => eventAt < (b.lastEmailAt ?? 0))) return done('ignored_stale', false);
    if (action !== 'cancel' && all.some((b) =>
      eventAt === b.lastEmailAt && event.contentHash === b.lastContentHash)) {
      return done('ignored_duplicate', false);
    }

    for (const id of legacyPhoneMatches) {
      const booking = bookings[id];
      Object.assign(booking, {
        externalBookingId: ext, phone: event.phone || '', source: 'agoda_email',
        isAgoda: true, priceMode: 'agoda', color: AGODA_COLOR,
      });
      if (action === 'new') {
        Object.assign(booking, stamp(booking), {
          status: booking.status ?? 'confirmed', lastContentHash: event.contentHash,
        });
      }
    }
    if (action === 'new') return done('ignored_duplicate', legacyPhoneMatches.length > 0);
  }

  if (action === 'cancel') {
    if (!mine.length) {
      // ยกเลิกมาก่อนใบจอง: ทำ tombstone ไว้ ใบจองที่ตามมาจะไม่ถูกสร้าง
      bookings[bookingId] = { externalBookingId: ext, room: '', status: 'cancelled', isAgoda: true,
        source: 'agoda_email', lastContentHash: event.contentHash, ...stamp({}) };
    }
    for (const id of mine) {
      Object.assign(bookings[id], stamp(bookings[id]), { status: 'cancelled', lastContentHash: event.contentHash });
      delete bookings[id].pendingChange;
    }
    return done('cancelled');
  }

  const stay = { checkin: event.checkin, checkout: event.checkout };
  const ids = Array.from({ length: event.roomCount }, (_, i) => mine[i] ?? (i ? `agoda_${ext}_${i + 1}` : bookingId));
  // ลูกค้าลดจำนวนห้อง -> ยกเลิกส่วนเกิน
  for (const id of mine.slice(ids.length)) Object.assign(bookings[id], stamp(bookings[id]), { status: 'cancelled' });

  const total = event.total != null
    ? Math.round(event.total / event.roomCount) // สมมติว่ายอดในอีเมลคือยอดรวมทุกห้อง
    : calcTotal(event.type, event.checkin, event.checkout, holidays);
  let pending = false;

  for (const [index, id] of ids.entries()) {
    const old = bookings[id];
    const room = findRoom(bookings, event.type, stay, { closed, ignoreIds: [id], preferred: old?.type === event.type ? old.room : '' });

    // แก้ไขแต่ห้องไม่ว่าง: คงห้อง/วันเดิมไว้กันขายซ้ำ แล้วให้คนตัดสินใจ
    if (!room && old?.room && old.status !== 'cancelled') {
      Object.assign(old, stamp(old), { status: 'pending_review', lastContentHash: event.contentHash,
        pendingChange: { ...stay, type: event.type } });
      pending = true;
      continue;
    }

    const next = {
      deposit: 0, note: '', // ค่าที่พนักงานแก้ไว้จะถูกคงจาก ...old
      ...old,
      room, type: event.type, ...stay,
      name: event.name, phone: event.phone || old?.phone || '',
      guests: Math.floor(event.guests / ids.length) + Number(index < event.guests % ids.length),
      extrabed: event.extrabed ? 300 : 0, total, totalPrice: total,
      priceMode: 'agoda', color: AGODA_COLOR, isAgoda: true,
      source: 'agoda_email', externalBookingId: ext,
      status: !room ? 'pending_review' : action === 'modify' ? 'modified' : 'confirmed',
      lastContentHash: event.contentHash, ...stamp(old ?? {}),
    };
    delete next.pendingChange;
    bookings[id] = next;
    if (!room) pending = true;
  }

  return {
    bookings,
    result: { outcome: pending ? 'pending_review' : action === 'modify' ? 'modified' : 'created',
      bookingId, ids: [...new Set([...ids, ...mine])] },
  };
}
