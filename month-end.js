import {demandGroups,rankDemand} from './dashboard-data.js';

// The original month stays at its existing path. Corrections append v2, v3, ...
export function versionsFor(snapshot) {
  if(!snapshot) return [];
  const {revisions,...original}=snapshot;
  return [original,...Object.values(revisions??{}).sort((a,b)=>a.version-b.version)];
}
export function ledgerFor(month, expenses={},includeIds=false) {
  return Object.entries(expenses).filter(([,e])=>e?.date?.startsWith(month+'-'))
    .sort(([a,x],[b,y])=>y.date.localeCompare(x.date) || (a<b?-1:a>b?1:0))
    .map(([id,e])=>({...(includeIds?{id}:{}),date:e.date,category:e.category,type:e.type,amountBeforeVat:e.amountBeforeVat,
      vatAmount:e.vatAmount,note:e.note??''}));
}

// Include the full reviewed breakdown. Only the digest travels in the request.
export async function reviewId(report,ledger) {
  const channelMix=[...report.channelMix].sort((a,b)=>a.channel<b.channel?-1:a.channel>b.channel?1:0);
  const bytes=new TextEncoder().encode(JSON.stringify([{...report,channelMix},ledger]));
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
}

function cell(value) {
  if(typeof value==='number' && Number.isFinite(value)) return String(value);
  let text=String(value??'');
  // Excel can interpret formulas even in quoted CSV cells.
  if(/^[\s\u0000-\u001f]*[=+@\-＝＋＠－]/u.test(text) || /^[\t\r\n]/.test(text)) text="'"+text;
  return '"'+text.replaceAll('"','""')+'"';
}

export function reportCsv(r,ledger,closedAt,version=1) {
  const rows=[['Z2 chic','รายงานประจำเดือน',r.month,'THB'],
    ['สถานะ',closedAt?'ปิดเดือนแล้ว':'รายงานเบื้องต้น'],
    ['จำนวนรายการที่ต้องตรวจสอบ',r.validation.length]];
  if(closedAt) rows.push(['ฉบับที่',version],['ปิดเดือนเมื่อ (เวลาไทย)',new Intl.DateTimeFormat('sv-SE',{
    timeZone:'Asia/Bangkok',dateStyle:'short',timeStyle:'medium'}).format(closedAt)],
    ['ตรวจสอบยอด Agoda และธนาคารแล้ว','ใช่']);
  rows.push([],['รายการ','จำนวน'],
    ['รายรับรวม',r.revenue],['รายได้ห้องพัก',r.roomRevenue],['ยอดรับจริง Agoda',r.agodaEarnings],
    ['รายรับจากการยกเลิก',r.cancellationRevenue],['รายรับจากการไม่มาเข้าพัก',r.noShowRevenue],
    ['ค่าคอมมิชชัน',r.commission],['ต้นทุนคงที่',r.fixedCosts],['ต้นทุนผันแปร',r.variableCosts],
    ['กำไร',r.profit],['ภาษีขาย',r.outputVat],['ภาษีซื้อ',r.inputVat],['ภาษีสุทธิ',r.netVat],
    ['คืนที่เปิดขาย',r.availableNights],['คืนที่ปิดห้อง',r.closedNights],['คืนที่ขาย',r.soldNights],
    ['อัตราเข้าพัก (%)',r.occupancy],['ADR',r.adr],['RevPAR',r.revpar],['ADR สุทธิ',r.netAdr],
    ['ระยะเวลาจองล่วงหน้า (วัน)',r.leadTime],['จำนวนคืนเฉลี่ย',r.lengthOfStay],
    ['ต้นทุนผันแปรต่อคืน',r.variablePerNight],['จุดคุ้มทุน (คืน)',r.breakEvenNights],
    [],['ช่องทาง','คืนที่ขาย','สัดส่วนคืน (%)','รายได้','สัดส่วนรายได้ (%)']);
  for(const c of r.channelMix) rows.push([c.channel,c.soldNights,c.nightPercent,c.revenue,c.revenuePercent]);
  rows.push([],['วันที่','คืนที่เปิดขาย','คืนที่ขาย','อัตราเข้าพัก (%)']);
  for(const d of r.daily) rows.push([d.date,d.availableNights,d.soldNights,d.occupancy]);
  const groups=demandGroups(r);
  for(const [key,label] of [['types','ประเภทห้อง'],['rooms','เลขห้อง'],['weekdays','วันในสัปดาห์']]){
    if(!groups[key].length) continue;
    rows.push([],[label,'คืนที่ขาย','คืนที่เปิดขาย','อัตราเข้าพัก (%)',key==='weekdays'?'เฉลี่ยต่อวัน':'']);
    for(const row of rankDemand(groups[key]).ranked){
      const rounded=v=>v==null?'':Math.round(v*100)/100;
      rows.push([row.label,row.soldNights,row.availableNights,rounded(row.occupancy),key==='weekdays'?rounded(row.score):'']);
    }
  }
  rows.push([],['วันที่','หมวดหมู่','ประเภท','ก่อน VAT','VAT','ยอดรวม','หมายเหตุ']);
  for(const e of ledger) rows.push([e.date,e.category,e.type==='fixed'?'คงที่':'ผันแปร',
    e.amountBeforeVat,e.vatAmount,Math.round((e.amountBeforeVat+e.vatAmount)*100)/100,e.note]);
  return '\uFEFF'+rows.map(row=>row.map(cell).join(',')).join('\r\n')+'\r\n';
}
