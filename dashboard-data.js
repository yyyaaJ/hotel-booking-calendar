import {bookingDay,bookingStatus,day,iso,inactive,roomNumber,ROOMS,monthBounds,channelFor} from './booking-fields.js';

export function shiftMonth(month,offset) {
  const d = new Date(month+'-01T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth()+offset);
  return d.toISOString().slice(0,7);
}

export function withDetails(records,details) {
  return Object.fromEntries(Object.entries(records).map(([id,b])=>{
    const info = details[id] || {};
    if (!b || typeof b !== 'object') return [id,b];
    const row = {...b};
    if (!bookingStatus(b) && info.status) row.status = info.status;
    if ((!Number.isFinite(bookingDay(b)) || bookingDay(b)>day(b.checkin)) && info.createdAt != null)
      row.createdAt = info.createdAt;
    return [id,row];
  }));
}

export function arrivals(bookings,today,horizon) {
  const first = day(today);
  return Object.entries(bookings).filter(([,b])=>b && !inactive(bookingStatus(b)) &&
    day(b.checkin)>=first && day(b.checkin)<first+horizon && day(b.checkout)>day(b.checkin))
    .sort(([,a],[,b])=>a.checkin.localeCompare(b.checkin))
    .map(([id,b])=>({id,room:roomNumber(b.room),from:b.checkin,to:b.checkout,
      channel:channelFor(b),pending:bookingStatus(b)==='pending_review'||!ROOMS.includes(roomNumber(b.room))}));
}

export function dateLimits(month) {
  const {first,limit}=monthBounds(month);
  return [iso(first),iso(limit-1)];
}

const weekdays=['จันทร์','อังคาร','พุธ','พฤหัสบดี','ศุกร์','เสาร์','อาทิตย์'];
export function demandGroups(report) {
  const rooms=[],types=new Map(),dates=[];
  const weekdaysTotal=weekdays.map(label=>({label,soldNights:0,availableNights:0,days:0}));
  for(const r of report.roomUsage??[]){
    rooms.push({...r,label:r.room});
    if(!types.has(r.type)) types.set(r.type,{label:r.type,soldNights:0,availableNights:0,count:0});
    const group=types.get(r.type);
    group.count++;
    group.soldNights+=r.soldNights;
    group.availableNights+=r.availableNights;
  }
  for(const d of report.daily){
    const group=weekdaysTotal[(day(d.date)+3)%7];
    dates.push({...d,label:d.date.slice(8)+' · '+group.label});
    if(!d.availableNights) continue;
    group.days++;
    group.soldNights+=d.soldNights;
    group.availableNights+=d.availableNights;
  }
  return {types:[...types.values()],rooms,weekdays:weekdaysTotal,dates};
}

export function rankDemand(rows,byOccupancy=false) {
  const ranked=rows.map(r=>{
    const occupancy=r.availableNights?100*r.soldNights/r.availableNights:null;
    const score=occupancy===null?null:byOccupancy?occupancy:r.soldNights/(r.days??1);
    return {...r,occupancy,score};
  }).sort((a,b)=>(b.score??-1)-(a.score??-1));
  const open=ranked.filter(r=>r.score!==null);
  const high=open[0]?.score,low=open.at(-1)?.score;
  return {ranked,high,low,best:open.filter(r=>r.score===high),least:open.filter(r=>r.score===low)};
}
