import { ROOMS, day, iso, amount, roomNumber, channelFor, stayAmount, bookingDay,
  bookingStatus, inactive, monthBounds, bookingEntries } from './booking-fields.js';

const present = value => typeof value === 'string' && value.trim().length > 0;

// A Firebase key identifies one room record. An Agoda reservation can span rooms.
export function validateBookings(bookings, {month, adjustments = {}, agodaEarnings = null} = {}) {
  const {first,limit} = month === undefined
    ? {first:-Infinity,limit:Infinity} : monthBounds(month);
  const issues = [];
  const roomStays = new Map();
  const entries = bookingEntries(bookings);
  // Count before filtering so a repeated key in another month remains detectable.
  const counts = new Map();
  for (const [id] of entries) counts.set(id,(counts.get(id) ?? 0)+1);
  const flaggedIds = new Set();
  const externalRooms = new Map();
  const inPeriod = n => n >= first && n < limit;

  for (const [bookingId,b] of entries) {
    const flag = (code,reason,details={}) => issues.push({bookingId,code,reason,...details});
    if (!b || typeof b !== 'object' || Array.isArray(b)) {
      flag('invalid_record','Booking record is missing or malformed.');
      continue;
    }
    const status = bookingStatus(b);
    const agoda = channelFor(b) === 'Agoda';
    const start = day(b.checkin), end = day(b.checkout);
    const room = roomNumber(b.room);
    const extra = adjustments?.[bookingId] ?? {};
    const validStay = start < end;
    // The worker stores an empty cancellation marker if the cancellation arrives first.
    if (status === 'cancelled' && b.source === 'agoda_email' && b.externalBookingId &&
        !room && !b.checkin && !b.checkout) continue;

    if (month !== undefined) {
      if (inactive(status)) {
        const feeDay = day(extra.feeDate ?? b.checkin);
        if (Number.isFinite(feeDay) && !inPeriod(feeDay)) continue;
      } else if (validStay) {
        if (end <= first || start >= limit) continue;
      } else {
        // Keep undatable records visible. Otherwise use the nearest known stay date.
        const anchor = Number.isFinite(start) ? start : end-1;
        if (Number.isFinite(anchor) && !inPeriod(anchor)) continue;
      }
    }

    if (!bookingId.trim() || (Array.isArray(bookings) && !String(b.id ?? '').trim()))
      flag('missing_id','Missing booking ID. The row index is shown instead.');
    if (counts.get(bookingId)>1 && !flaggedIds.has(bookingId)) {
      flag('duplicate_id','Duplicate booking ID.');
      flaggedIds.add(bookingId);
    }

    for (const [field,n,label] of [['checkin',start,'check-in'],['checkout',end,'check-out']]) {
      if (!present(b[field])) flag('missing_'+field,'Missing '+label+' date.');
      else if (!Number.isFinite(n)) flag('invalid_'+field,'Invalid '+label+' date. Use YYYY-MM-DD.');
    }
    if (end <= start) flag('invalid_stay','Check-out must be after check-in.');
    if (!room) flag('missing_room','Missing room number.');
    else if (!ROOMS.includes(room)) flag('unknown_room','Unknown room number.');
    if (!status) flag('missing_status','Missing booking status.');

    if (inactive(status)) continue;
    if (!agoda) {
      if (!present(extra.channel)) flag('missing_channel','Missing booking channel.');
      if (!amount(stayAmount(b))) flag('invalid_price','Missing or invalid stay price.');
      if (!amount(extra.commission)) flag('invalid_commission','Enter a non-negative commission, including zero.');
    } else if (month !== undefined && validStay && ROOMS.includes(room) && !amount(agodaEarnings)) {
      flag('missing_agoda_earnings','Enter the monthly Agoda earnings once for '+month+'.');
    }
    if (!present(extra.paymentMethod)) flag('missing_payment','Missing room payment method.');
    const booked = bookingDay(b);
    if (!Number.isFinite(booked)) flag('missing_booking_date','Missing or invalid booking creation date.');
    else if (booked > start) flag('late_booking_date','Booking date is after check-in.');

    if (!ROOMS.includes(room)) continue;
    const external = String(b.externalBookingId ?? '').trim() ||
      (agoda && /^agoda_(\d+)(?:_\d+)?$/.exec(bookingId)?.[1]);
    if (external) {
      const key = JSON.stringify([external,room]);
      const other = externalRooms.get(key);
      if (other && other.bookingId !== bookingId) {
        const reason = 'Repeated external booking ID for room '+room+'.';
        flag('duplicate_external_id',reason,{relatedBookingId:other.bookingId});
        other.flag('duplicate_external_id',reason,{relatedBookingId:bookingId});
      } else externalRooms.set(key,{bookingId,flag});
    }
    if (!validStay) continue;
    if (!roomStays.has(room)) roomStays.set(room,[]);
    roomStays.get(room).push({bookingId,start:Math.max(first,start),end:Math.min(limit,end),flag});
  }

  // Compare every intersecting pair, including short stays nested inside long ones.
  for (const [room,stays] of roomStays) {
    stays.sort((a,b)=>a.start-b.start);
    for (let i=0; i<stays.length; i++) {
      const a = stays[i];
      for (let j=i+1; j<stays.length && stays[j].start<a.end; j++) {
        const b = stays[j];
        const reason = 'Room '+room+' overlaps from '+iso(b.start)+' until '+iso(Math.min(a.end,b.end))+' (exclusive).';
        a.flag('overlap',reason,{relatedBookingId:b.bookingId});
        b.flag('overlap',reason,{relatedBookingId:a.bookingId});
      }
    }
  }
  return issues;
}
