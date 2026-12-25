import { ROOMS, ROOM_TYPES, day, iso, amount, roomNumber, channelFor, stayAmount, bookingDay,
  bookingStatus, inactive, monthBounds, bookingEntries } from './booking-fields.js';
import { validateBookings } from './validation.js';
export { ROOMS, validateBookings };

const NA = 'n/a';
const round = n => Number.isFinite(n) ? Math.round((n + Math.sign(n)*1e-9)*100)/100 : NA;
const ratio = (n,d) => Number.isFinite(n) && d > 0 ? round(n/d) : NA;

export function breakEvenNights(fixedCosts, adr, variablePerNight) {
  if (![fixedCosts, adr, variablePerNight].every(amount) || adr <= variablePerNight) return NA;
  return ratio(fixedCosts, adr-variablePerNight);
}

// Round cumulative shares to satang so adjacent months always reconcile.
function share(value, start, end, nights) {
  const cents = Math.round(value*100);
  return (Math.round(cents*end/nights)-Math.round(cents*start/nights))/100;
}

// adjustments is optional calculation input keyed by Firebase booking key.
// No inferred commission, cancellation charge or no-show charge.
export function monthlyReport(month, {
  bookings = {}, closures = {}, expenses = {}, adjustments = {},
  agodaEarnings = null, vatMode = 'none', vatRate = 7
} = {}) {
  const {first,limit} = monthBounds(month);
  if (!['none','included','excluded'].includes(vatMode) || !amount(vatRate) || vatRate > 100)
    throw RangeError('Invalid VAT settings');
  if (agodaEarnings !== null && !amount(agodaEarnings)) throw RangeError('Invalid Agoda earnings');
  const days = Array.from({length:limit-first}, (_,i) => ({
    date:iso(first+i), closed:new Set(), occupied:new Set(), soldNights:0
  }));
  for (const c of Object.values(closures ?? {})) {
    if (!c) continue;
    const room = roomNumber(c.room);
    if (!ROOMS.includes(room)) continue;
    const end = Math.min(day(c.to),limit);
    for (let i=Math.max(day(c.from),first); i<end; i++) days[i-first].closed.add(room);
  }

  const channels = new Map();
  const agoda = {soldNights:0,revenue:agodaEarnings};
  let otherRevenue=0;
  let commission=0, cancellationRevenue=0, noShowRevenue=0;
  let arrivals=0, stayDays=0, leadDays=0, leadCount=0;
  const missingPrices = [];
  for (const [id,b] of bookingEntries(bookings)) {
    if (!b) continue;
    const arrival = day(b.checkin), departure = day(b.checkout);
    const status = bookingStatus(b);
    const extra = adjustments?.[id] ?? {};
    const channel = channelFor(b);
    if (inactive(status)) {
      // Manual Agoda earnings already cover the whole Agoda settlement.
      const feeDay = day(extra.feeDate ?? b.checkin);
      if (channel !== 'Agoda' && feeDay >= first && feeDay < limit && amount(extra.fee)) {
        if (status.startsWith('cancel')) cancellationRevenue += extra.fee;
        else noShowRevenue += extra.fee;
      }
      continue;
    }
    const start = Math.max(first,arrival), end = Math.min(limit,departure);
    const room=roomNumber(b.room);
    if (!(start < end) || !ROOMS.includes(room)) continue;
    const nights = departure-arrival;
    for (let i=start; i<end; i++) {
      days[i-first].soldNights++;
      days[i-first].occupied.add(room);
    }
    // Only the calendar's Agoda markers select manual monthly settlement.
    const label=typeof extra.channel==='string' ? extra.channel.trim() : '';
    const key=label && !/^agoda$/i.test(label) ? label : 'Other';
    if(channel!=='Agoda' && !channels.has(key)) channels.set(key,{soldNights:0,revenue:0});
    const row=channel==='Agoda' ? agoda : channels.get(key);
    row.soldNights += end-start;
    if (arrival >= first) {
      arrivals++;
      stayDays += nights;
      const booked = bookingDay(b);
      if (booked <= arrival) {
        leadDays += arrival-booked;
        leadCount++;
      }
    }
    if (channel === 'Agoda') continue;
    const total = stayAmount(b);
    if (amount(total)) {
      const portion=share(total,start-arrival,end-arrival,nights);
      row.revenue+=portion;
      otherRevenue+=portion;
    } else {
      row.revenue=NaN;
      missingPrices.push(id);
    }
    if (amount(extra.commission))
      commission += share(extra.commission,start-arrival,end-arrival,nights);
  }

  // Count each assigned room once per night in the usage breakdown, even
  // while the owner is resolving duplicate reservations in a draft.
  const roomUsage=Object.entries(ROOM_TYPES).flatMap(([type,rooms])=>rooms.map(room=>({
    room,type,soldNights:days.filter(d=>d.occupied.has(room)).length,
    availableNights:days.filter(d=>!d.closed.has(room)).length
  })));
  const daily = days.map(({date,closed,soldNights}) => {
    const availableNights = ROOMS.length-closed.size;
    return {date,availableNights,soldNights,occupancy:ratio(100*soldNights,availableNights)};
  });
  const sold = daily.reduce((sum,d)=>sum+d.soldNights,0);
  const available = daily.reduce((sum,d)=>sum+d.availableNights,0);
  const missingAgoda = agoda.soldNights > 0 && agodaEarnings === null;
  const roomRevenue = missingAgoda || missingPrices.length ? NaN :
    round(otherRevenue + (agodaEarnings ?? 0));
  const revenue = roomRevenue + cancellationRevenue + noShowRevenue;
  if(!channels.size) channels.set('Other',{soldNights:0,revenue:0});
  channels.set('Agoda',agoda);
  const channelMix = Array.from(channels,([channel,row]) => {
    const value = row.revenue;
    return {channel,soldNights:row.soldNights,nightPercent:ratio(100*row.soldNights,sold),
      revenue:round(value),revenuePercent:ratio(100*(value ?? 0),roomRevenue)};
  });

  let fixed=0, variable=0, inputVat=0;
  for (const e of Object.values(expenses ?? {})) {
    if (!e) continue;
    const when = day(e.date);
    if (!(when>=first && when<limit)) continue;
    if (!amount(e.amountBeforeVat) || !amount(e.vatAmount) || !['fixed','variable'].includes(e.type))
      throw RangeError('Invalid expense');
    const cost = e.amountBeforeVat + (vatMode === 'none' ? e.vatAmount : 0);
    if (e.type === 'fixed') fixed += cost;
    else variable += cost;
    if (vatMode !== 'none') inputVat += e.vatAmount;
  }
  const outputVat = vatMode === 'none' ? 0 :
    revenue*vatRate/(vatMode === 'included' ? 100+vatRate : 100);
  const beforeVat = revenue - (vatMode === 'included' ? outputVat : 0);
  return {
    month,daily,roomUsage,channelMix,missingPrices,missingAgoda,agodaEarnings,
    validation:validateBookings(bookings,{month,adjustments,agodaEarnings}),
    availableNights:available,closedNights:days.length*ROOMS.length-available,soldNights:sold,
    occupancy:ratio(100*sold,available),adr:ratio(roomRevenue,sold),
    revpar:ratio(roomRevenue,available),netAdr:ratio(roomRevenue-commission,sold),
    arrivals,leadCount,leadTime:ratio(leadDays,leadCount),lengthOfStay:ratio(stayDays,arrivals),
    roomRevenue:round(roomRevenue),cancellationRevenue:round(cancellationRevenue),
    noShowRevenue:round(noShowRevenue),revenue:round(revenue),commission:round(commission),
    variableCosts:round(variable),fixedCosts:round(fixed),variablePerNight:ratio(variable,sold),
    profit:round(beforeVat-commission-fixed-variable),
    outputVat:round(outputVat),inputVat:round(inputVat),netVat:round(outputVat-inputVat),
    breakEvenNights:sold ? breakEvenNights(fixed,roomRevenue/sold,variable/sold) : NA
  };
}
