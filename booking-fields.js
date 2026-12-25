// Shared report and validation helpers. Date strings are Bangkok civil dates. UTC day
// numbers are just an integer calendar, independent of the browser's timezone.
const DAY = 86400000;
// Calendar inventory. The integration test checks this against the worker.
export const ROOM_TYPES = Object.freeze({
  'Pool View':['101'], 'Deluxe Pool View':['102'],
  'Family Suite':['201','206','207','301','306','307','401','406','407','506','507'],
  'Superior Room Twin':['202','203','204','205','302','303','304','305','403'],
  'Superior Room':['402','501','502','503','504','505'],
  'Deluxe Room':['404','405']
});
export const ROOMS = Object.freeze(Object.values(ROOM_TYPES).flat().sort());
const bangkok = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'Asia/Bangkok', year:'numeric', month:'2-digit', day:'2-digit'
});

export function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && iso(ms/DAY) === value ? ms/DAY : NaN;
}
export const iso = n => new Date(n*DAY).toISOString().slice(0,10);
export const amount = n => Number.isFinite(n) && n >= 0;
export const roomNumber = v => String(v ?? '').trim().replace(/^(room|ห้อง)\s*/i,'').trim();

export function bookingDay(b) {
  if (!Number.isFinite(b.createdAt) || Math.abs(b.createdAt) > 8.64e15) return NaN;
  return day(bangkok.format(b.createdAt));
}

export const bookingStatus = b => String(b.status ?? '').trim().toLowerCase().replace(/[ -]/g,'_');
export const inactive = status => ['cancelled','canceled','no_show','noshow'].includes(status);

export function bookingEntries(bookings) {
  const entries = Object.entries(bookings ?? {});
  // The calendar's flattened rows carry the original Firebase key in id.
  if (!Array.isArray(bookings)) return entries;
  return entries.map(([index,b]) => [String(b?.id ?? '').trim() || index,b]);
}

export function channelFor(b) {
  return b.isAgoda === true || b.source === 'agoda_email' || b.priceMode === 'agoda'
    || String(b.color).toLowerCase() === '#ff7b00' ? 'Agoda' : 'Other';
}

export function stayAmount(b) {
  if (amount(b.totalPrice)) return b.totalPrice;
  if (amount(b.roomTotal) && amount(b.extrabed ?? 0))
    return b.roomTotal + (b.extrabed ?? 0)*(day(b.checkout)-day(b.checkin));
  return NaN;
}

export function monthBounds(month) {
  const first = day(month + '-01');
  if (!Number.isFinite(first)) throw RangeError('Expected YYYY-MM');
  const next = new Date(first*DAY);
  next.setUTCMonth(next.getUTCMonth()+1);
  const limit = next.getTime()/DAY;
  return {first,limit};
}
