import { monthlyReport } from './report.js';
import { day,iso,bookingStatus,bookingDay,channelFor,monthBounds } from './booking-fields.js';
import { arrivals,withDetails,shiftMonth,dateLimits,demandGroups,rankDemand } from './dashboard-data.js';
import { financeData } from './finance-data.js';
import { ledgerFor,reviewId,reportCsv,versionsFor } from './month-end.js';

const $ = id=>document.getElementById(id);
const demo = location.origin==='http://127.0.0.1:4174';
const today = ()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Bangkok'}).format(new Date());
const monthLabel = m=>new Intl.DateTimeFormat('th-TH-u-ca-gregory',{month:'long',year:'numeric',timeZone:'UTC'}).format(new Date(m+'-01'));
const num = n=>Number.isFinite(n)?n.toLocaleString('en-US',{maximumFractionDigits:2}):'—';
const money = n=>Number.isFinite(n)?'฿'+num(n):'—';
const pct = n=>Number.isFinite(n)?num(n)+'%':'—';
const $main = document.querySelector('main');
let month=today().slice(0,7), horizon=30, showAll=false;
const selected=new URL(location.href).searchParams.get('month');
if(/^20\d{2}-(0[1-9]|1[0-2])$/.test(selected)) month=selected;
let state={},bookings={},report,activeId,api,saveDetails,session=0,stops=[];
let costs=[],closed,reviewed,authUser;
let expenseId,expenseBefore,agodaBefore,rankTab='types';
let revisionBase=0,selectedVersion=0,latest;
function node(tag,text,cls) {
  const el=document.createElement(tag);
  if(text!=null) el.textContent=text;
  if(cls) el.className=cls;
  return el;
}
function button(text,action,cls) {
  const el=node('button',text,cls);
  el.type='button';
  el.onclick=action;
  return el;
}
function table(id,headers,rows,empty='ไม่มีรายการ') {
  const t=node('table'), tr=t.createTHead().insertRow();
  headers.forEach(h=>tr.append(node('th',h)));
  const body=t.createTBody();
  for(const cells of rows) {
    const row=body.insertRow();
    for(const value of cells) row.insertCell().append(value ?? '—');
  }
  $(id).replaceChildren(rows.length?t:node('p',empty));
}

function summary(reports) {
  const cards=[['รายรับรวม','revenue',money],['กำไร','profit',money],['อัตราเข้าพัก','occupancy',pct],['ราคาเฉลี่ย · ADR','adr',money]];
  $('cards').replaceChildren(...cards.map(([title,key,format])=>{
    const box=node('article');
    box.append(node('span',title),node('b',format(report[key])),
      node('small','เดือนก่อน  '+format(reports[1][key])),node('small','ปีก่อน  '+format(reports[2][key])));
    return box;
  }));
  const rows=[...cards,['รายได้ห้องพัก','roomRevenue',money],['รายได้ต่อห้องที่เปิดขาย · RevPAR','revpar',money],
    ['ADR สุทธิ','netAdr',money],['คืนที่เปิดขาย','availableNights'],['คืนที่ปิดห้อง','closedNights'],
    ['คืนที่ขาย','soldNights'],['ระยะเวลาจองล่วงหน้า (วัน)','leadTime'],['จำนวนคืนเฉลี่ย','lengthOfStay'],
    ['รายรับจากการยกเลิก','cancellationRevenue',money],['รายรับจากการไม่มาเข้าพัก','noShowRevenue',money],
    ['ค่าคอมมิชชัน','commission',money],['ต้นทุนคงที่','fixedCosts',money],['ต้นทุนผันแปร','variableCosts',money],
    ['ต้นทุนผันแปรต่อคืน','variablePerNight',money],['จุดคุ้มทุน (คืน)','breakEvenNights']];
  table('comparison',['ตัวชี้วัด',...reports.map(r=>monthLabel(r.month)+(r.validation.length?' *':''))],
    rows.map(([title,key,format=num])=>[title,...reports.map(r=>format(r[key]))]));
  $('comparison').append(node('p','* ยอดเบื้องต้น มีรายการที่ต้องตรวจสอบ · — ยังไม่มีข้อมูลหรือคำนวณไม่ได้'));
}

function charts() {
  $('sold').textContent=num(report.soldNights)+' / '+num(report.availableNights)+' คืน';
  const graph=$('graph');
  graph.replaceChildren();
  for(const n of [0,25,50,75,100]){
    const tick=node('div',null,'tick');
    tick.style.bottom=n+'%';
    tick.append(node('span',n+'%'));
    graph.append(tick);
  }
  $('dayInfo').textContent='เลือกแท่งกราฟเพื่อดูจำนวนห้อง';
  report.daily.forEach((d,i)=>{
    const desc=d.date+' · '+pct(d.occupancy)+' · '+d.soldNights+'/'+d.availableNights+' ห้อง';
    const inspect=()=>$('dayInfo').textContent=desc;
    const bar=button('',inspect);
    bar.setAttribute('aria-label',desc);
    bar.onmouseenter=bar.onfocus=inspect;
    const fill=node('i');
    fill.style.height=Math.min(100,Number(d.occupancy)||0)+'%';
    if(d.occupancy>100) fill.style.background='var(--orange)';
    bar.append(fill);
    if(i===0 || (i+1)%5===0) bar.append(node('em',i+1));
    graph.append(bar);
  });
  const ring=node('div',null,'ring'),legend=node('div',null,'legend');
  const segments=[];
  let edge=0;
  const center=node('div',num(report.soldNights));
  center.append(node('small','คืนที่ขาย'));
  ring.append(center);
  const sorted=[...report.channelMix].sort((a,b)=>b.soldNights-a.soldNights);
  sorted.forEach((row,i)=>{
    const line=node('p'),dot=node('i');
    const color=row.channel==='Agoda'?'var(--orange)':row.channel==='Other'?'#81969c':i===0?'var(--green)':'hsl('+(180+i*47)%360+' 48% 46%)';
    dot.style.background=color;
    if(row.revenuePercent>0){
      const end=edge+row.revenuePercent;
      segments.push(color+' '+edge+'% '+end+'%');
      edge=end;
    }
    line.append(dot,row.channel==='Other'?'อื่น ๆ':row.channel,node('b',money(row.revenue)),pct(row.revenuePercent)+' · '+row.soldNights+' คืน');
    legend.append(line);
  });
  ring.style.background=segments.length?'conic-gradient('+segments.join(',')+')':'#e5ecea';
  $('mix').replaceChildren(ring,legend);
  $('agodaAction').textContent=(report.agodaEarnings==null?'กรอก':'แก้ไข')+'ยอดรับจริงจาก Agoda →';
}

const reasons={
  missing_room:'ไม่มีเลขห้อง',unknown_room:'ไม่พบห้องนี้',missing_status:'ไม่มีสถานะ',missing_channel:'ไม่มีช่องทางจอง',
  missing_payment:'ไม่มีวิธีชำระค่าห้อง',invalid_commission:'กรอกค่าคอมมิชชัน (กรอก 0 ได้)',
  invalid_price:'ราคาห้องขาดหายหรือไม่ถูกต้อง',missing_booking_date:'ไม่มีวันที่จองที่ถูกต้อง',
  late_booking_date:'วันที่จองอยู่หลังวันเข้าพัก',missing_agoda_earnings:'ยังไม่ได้กรอกยอด Agoda รายเดือน',
  invalid_stay:'วันออกต้องหลังวันเข้าพัก',missing_checkin:'ไม่มีวันเข้า',missing_checkout:'ไม่มีวันออก',
  invalid_checkin:'วันเข้าไม่ถูกต้อง',invalid_checkout:'วันออกไม่ถูกต้อง',duplicate_external_id:'เลขจองภายนอกซ้ำในห้องเดียวกัน',
  duplicate_id:'รหัสการจองซ้ำ',invalid_record:'รายการไม่สมบูรณ์',missing_id:'ไม่มีรหัสการจอง'
};
function validation() {
  const groups=new Map();
  for(const item of report.validation) {
    if(!groups.has(item.bookingId)) groups.set(item.bookingId,[]);
    groups.get(item.bookingId).push(item);
  }
  if(showAll){
    const {first,limit}=monthBounds(month);
    for(const [id,b] of Object.entries(bookings))
      if(b && day(b.checkin)<limit && day(b.checkout)>first && !groups.has(id)) groups.set(id,[]);
  }
  $('toggleRows').textContent=showAll?'เฉพาะที่ต้องตรวจสอบ':'ดูการจองทั้งหมด';
  $('checkTitle').textContent='ตรวจสอบข้อมูล · '+report.validation.length+' ข้อ';
  $('checkLink').textContent='ตรวจสอบ ('+report.validation.length+')';
  const rows=Array.from(groups,([id,items])=>{
    const info=node('div'),actions=node('div'),record=bookings[id];
    for(const issue of items) {
      const reason=issue.code==='overlap' ? 'ห้องซ้อนกัน '+(issue.reason.match(/\d{4}-\d{2}-\d{2}/g)||[]).join(' ถึง ') : reasons[issue.code]||issue.reason;
      info.append(node('div',reason+(issue.relatedBookingId?' · '+issue.relatedBookingId:'')));
    }
    if(!items.length) info.append('ครบถ้วน');
    if(items.some(i=>i.code==='missing_agoda_earnings')) actions.append(button('ยอด Agoda',()=>openForm('agoda')));
    if(record) actions.append(button('ข้อมูลเสริม',()=>openForm('details',id)));
    const label=node('div',id);
    label.append(node('p','ห้อง '+(record?.room||'—')+' · '+(record?.checkin||'—')));
    return [label,info,actions];
  });
  table('issues',['รหัสการจอง','รายละเอียด','จัดการ'],rows,'ตรวจสอบแล้ว ไม่พบปัญหา');
}

function future() {
  const start=today();
  const ranges=[30,60,90].map(n=>{
    const rows=arrivals(bookings,start,n);
    const btn=button(n+' วัน · '+rows.length,()=>{horizon=n;future()});
    btn.setAttribute('aria-pressed',n===horizon);
    if(n===horizon){
      $('period').textContent='เช็กอินตั้งแต่ '+start+' ถึง '+iso(day(start)+n-1)+' · รวมวันนี้';
      table('arrivals',['วันเข้า','วันออก','ห้อง','ช่องทาง','รหัสการจอง','สถานะ'],rows.map(r=>[
        r.from,r.to,r.room||'—',r.channel==='Agoda'?'Agoda':state.report_details[r.id]?.channel||'อื่น ๆ',r.id,
        r.pending?'รอตรวจสอบ':'จองไว้']));
    }
    return btn;
  });
  $('ranges').replaceChildren(...ranges);
}

function demand() {
  const groups=demandGroups(report);
  const tabs={types:'ประเภทห้อง',rooms:'เลขห้อง',weekdays:'วันในสัปดาห์',dates:'วันที่'};
  if(!groups[rankTab].length) rankTab='weekdays';
  const occupancy=$('rankMetric').value==='occupancy';
  const weekly=rankTab==='weekdays';
  $('rankMetric').options[0].textContent=weekly?'จำนวนห้องเฉลี่ยต่อวัน':rankTab==='dates'?'จำนวนห้องที่ขาย':'จำนวนคืนที่ขาย';
  $('rankTabs').replaceChildren(...Object.entries(tabs).map(([key,title])=>{
    const btn=button(title,()=>{rankTab=key;demand()});
    btn.disabled=!groups[key].length;
    btn.setAttribute('aria-pressed',key===rankTab);
    return btn;
  }));
  $('rankNote').textContent=(!report.roomUsage?'รายงานเดิมไม่มีข้อมูลแยกรายห้อง · ':'')+
    (occupancy?'คำนวณจากคืนที่ขาย ÷ คืนที่เปิดขาย':weekly?'เฉลี่ยตามจำนวนวันที่เปิดขายของแต่ละวันในสัปดาห์':
      'นับคืนพักรวม Agoda ตามยอดจองทั้งเดือน ไม่รวมการยกเลิกและไม่มาเข้าพัก')+
    ' · ไม่จัดอันดับเมื่อปิดขายตลอดช่วง';
  const {ranked,best,least,high,low}=rankDemand(groups[rankTab],occupancy);
  const score=value=>occupancy?pct(value):num(value)+(weekly?' ห้อง/วัน':rankTab==='dates'?' ห้อง':' คืน');
  const summary=$('rankSummary');
  summary.replaceChildren();
  if(high===low){
    summary.append(node('div',high===undefined?'ไม่มีช่วงที่เปิดขาย':high===0?'ยังไม่มียอดขายในเดือนนี้':
      best.length===1?'เปิดขายเพียงรายการเดียว · '+best[0].label+' · '+score(high):'ยอดเท่ากันทุกอันดับ · '+score(high)));
  }else{
    for(const [title,list,value] of [['ขายมากที่สุด',best,high],['ขายน้อยที่สุด',least,low]]){
      const box=node('div');
      const names=list.slice(0,3).map(r=>r.label).join(', ')+(list.length>3?' และอีก '+(list.length-3)+' รายการ':'');
      box.append(title,node('b',names),score(value));
      summary.append(box);
    }
  }
  let position=0;
  const columns=['อันดับ',tabs[rankTab],weekly?'เฉลี่ย/วัน':'คืนที่ขาย',weekly?'คืนที่ขาย':'คืนที่เปิดขาย','อัตราเข้าพัก'];
  table('rankTable',columns,ranked.map((r,i)=>{
    if(!i || ranked[i-1].score!==r.score) position=i+1;
    const name=node('span',r.label);
    if(r.type) name.append(node('small',' · '+r.type));
    if(r.count) name.append(node('small',' · '+r.count+' ห้อง'));
    if(weekly) name.append(node('small',' · '+r.days+' วัน'));
    const rate=node('span',pct(r.occupancy));
    if(r.occupancy!==null){
      const bar=node('meter');
      bar.max=100;bar.value=r.occupancy;bar.setAttribute('aria-label','อัตราเข้าพัก');
      rate.append(bar);
    }
    return [r.score===null?'—':position,name,weekly?num(r.soldNights/r.days):r.soldNights,weekly?r.soldNights:r.availableNights,rate];
  }));
}
$('rankMetric').onchange=demand;

function render() {
  const versions=versionsFor(state.monthly_summary[month]);
  latest=versions.at(-1);
  if(revisionBase && latest?.version!==revisionBase) revisionBase=selectedVersion=0;
  closed=revisionBase?null:versions.find(v=>v.version===selectedVersion)??latest;
  $('history').hidden=!latest;
  $('version').replaceChildren(...versions.slice().reverse().map(v=>{
    const label='ฉบับที่ '+v.version+(v===latest?' (ล่าสุด)':'')+' · '+new Date(v.closedAt).toLocaleDateString('th-TH',{timeZone:'Asia/Bangkok'});
    return new Option(label,v.version,false,v===closed);
  }));
  $('version').disabled=!!revisionBase;
  $('revise').hidden=!!revisionBase||closed!==latest;
  $('exitRevision').hidden=!revisionBase;
  $('closeMonth').textContent=revisionBase?'ปิดเดือนฉบับแก้ไข':'ปิดเดือน';
  const adjustments=state.report_details;
  bookings=withDetails(state.bookings,adjustments);
  const reports=[0,-1,-12].map(offset=>{
    const m=shiftMonth(month,offset);
    const frozen=offset===0?closed:versionsFor(state.monthly_summary[m]).at(-1);
    if(frozen) return {...frozen.report,validation:[],missingPrices:[],agodaEarnings:frozen.report.agodaEarnings??null};
    return monthlyReport(m,{bookings,adjustments,expenses:state.expenses,closures:state.room_closures,
      agodaEarnings:state.agoda_earnings[m]??null});
  });
  report=reports[0];
  const editable=closed?[]:ledgerFor(month,state.expenses,true);
  costs=closed ? closed.ledger??[] : editable.map(({id,...record})=>record);
  document.querySelectorAll('[data-open],#agodaAction,#checks').forEach(el=>el.hidden=!!closed);
  $('checkLink').hidden=!!closed;
  $('closeMonth').disabled=true;
  $('closeMonth').title='ยังไม่เปิดใช้บริการปิดเดือน';
  if(closed) for(const dlg of document.querySelectorAll('dialog[open]')) dlg.close();
  $('month').value=month;
  $('prev').disabled=month==='2000-01';
  $('next').disabled=month==='2099-12';
  $('title').textContent=monthLabel(month);
  $('notice').replaceChildren();
  $('notice').classList.toggle('closed',!!closed);
  if(closed) $('notice').textContent='ปิดเดือนแล้ว · ตรวจสอบยอด Agoda และธนาคารแล้ว · '+
    new Date(closed.closedAt).toLocaleString('th-TH',{timeZone:'Asia/Bangkok'})+' · ฉบับที่ '+closed.version;
  if(revisionBase){
    const old=latest.report;
    $('notice').append(node('strong','กำลังแก้ไขจากข้อมูลปัจจุบัน · ฉบับที่ '+revisionBase+
      ' มีรายรับ '+money(old.revenue)+' ค่าใช้จ่าย '+money(old.fixedCosts+old.variableCosts)+' กำไร '+money(old.profit)),
      node('div','รายการที่แก้ไขจะบันทึกทันที ตรวจสอบข้อมูลย้อนหลังให้ครบก่อนปิดเดือนอีกครั้ง ฉบับเดิมจะยังคงอยู่'));
  }
  if(report.validation.length){
    const link=node('a','ตรวจสอบ '+report.validation.length+' ข้อ →');
    link.href='#checks';
    $('notice').append('ยอดเบื้องต้น · ',link);
    if(report.missingAgoda) $('notice').append('  ยังขาดยอด Agoda ของเดือนนี้');
  }
  summary(reports);
  charts();
  demand();
  $('editAgoda').textContent=report.agodaEarnings==null?'กรอกยอด Agoda':'แก้ไขยอด Agoda';
  $('costTotal').textContent='รวม '+money(report.fixedCosts+report.variableCosts)+' · คงที่ '+money(report.fixedCosts)+' · ผันแปร '+money(report.variableCosts);
  const headers=['วันที่','หมวดหมู่','ประเภท','ยอดรวม','หมายเหตุ'];
  if(!closed) headers.unshift('จัดการ');
  table('ledger',headers,costs.map((e,i)=>{
    const row=[e.date,e.category,e.type==='fixed'?'คงที่':'ผันแปร',money(e.amountBeforeVat+e.vatAmount),e.note||'—'];
    if(!closed) row.unshift(button('แก้ไข',()=>openForm('expense',editable[i].id)));
    return row;
  }));
  if(!closed) validation();
  future();
  $('gate').hidden=true;
  $main.hidden=false;
}
$('toggleRows').onclick=()=>{showAll=!showAll;validation()};
$('version').onchange=e=>{selectedVersion=Number(e.target.value);render()};
$('revise').onclick=()=>{
  if(!latest || latest!==closed) return;
  revisionBase=latest.version;
  selectedVersion=0;
  showAll=false;
  render();
};
$('exitRevision').onclick=()=>{revisionBase=selectedVersion=0;render()};
function change(m){
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)||m<'2000-01'||m>'2099-12') { $('month').value=month;return; }
  const url=new URL(location.href);
  url.searchParams.set('month',m);
  history.replaceState(null,'',url);
  month=m;showAll=false;revisionBase=selectedVersion=0;render();
}
$('prev').onclick=()=>change(shiftMonth(month,-1));
$('next').onclick=()=>change(shiftMonth(month,1));
$('month').onchange=e=>change(e.target.value);
$('csv').onclick=()=>{
  const blob=new Blob([reportCsv(report,costs,closed?.closedAt,closed?.version)],{type:'text/csv;charset=utf-8'});
  const a=node('a');
  a.download='Z2-chic-'+month+(closed?'-closed-v'+closed.version:'-draft')+'.csv';
  a.href=URL.createObjectURL(blob);
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
};

async function confirmClose() { throw Error('Closing service offline'); }

function openForm(kind,id) {
  if(closed) return;
  const dlg=$(kind),form=dlg.querySelector('form'),f=form.elements;
  form.reset();
  form.querySelector('.error').textContent='';
  if(kind==='closing'){ return;
    if(report.validation.length) return;
    reviewed=reviewId(report,costs);
    $('closingTitle').textContent='ปิดเดือน '+monthLabel(month)+' · ฉบับที่ '+(revisionBase+1);
    $('review').replaceChildren();
    for(const [label,total] of [['ยอดรับจริง Agoda',report.agodaEarnings??0],['รายรับรวม',report.revenue],
      ['ค่าคอมมิชชัน',report.commission],['ค่าใช้จ่าย',report.fixedCosts+report.variableCosts],['กำไร',report.profit]]){
      const row=node('div',null,'row');
      row.append(node('span',label),node('b',money(total)));
      $('review').append(row);
    }
    if(revisionBase){
      const old=latest.report;
      $('review').append(node('p','ฉบับก่อนหน้า · รายรับ '+money(old.revenue)+' กำไร '+money(old.profit)+
        ' · ขาย '+old.soldNights+' คืน → '+report.soldNights+' คืน'));
    }
  }else if(kind==='expense'){
    expenseId=id;
    expenseBefore=id===undefined?null:state.expenses[id];
    $('expenseTitle').textContent=expenseBefore?'แก้ไขค่าใช้จ่าย':'เพิ่มค่าใช้จ่าย';
    [f.date.min,f.date.max]=dateLimits(month);
    f.date.value=today().startsWith(month)?today():f.date.min;
    f.amount.min=expenseBefore?.vatAmount??0;
    if(expenseBefore){
      const e=expenseBefore;
      f.date.value=e.date;
      f.category.value=e.category;
      f.type.value=e.type;
      f.amount.value=(e.amountBeforeVat+e.vatAmount).toFixed(2);
      f.note.value=e.note??'';
    }
  } else if(kind==='agoda'){
    agodaBefore=report.agodaEarnings;
    $('agodaMonth').textContent=monthLabel(month);
    f.amount.value=report.agodaEarnings??'';
  } else {
    activeId=id;
    const raw=state.bookings[id],info=state.report_details[id]||{};
    const isAgoda=channelFor(raw)==='Agoda';
    $('detailId').textContent=id+' · ห้อง '+(raw.room||'—');
    for(const key of ['date','status','channel','commission','paymentMethod','fee']){
      const input=f.namedItem(key);
      const skip=(key==='status'&&!!bookingStatus(raw)) ||
        (key==='date'&&Number.isFinite(bookingDay(raw))&&bookingDay(raw)<=day(raw.checkin)) ||
        (isAgoda&&['channel','commission','fee'].includes(key));
      input.parentElement.hidden=input.disabled=skip;
      input.value=key==='date'?(info.createdAt!=null?iso(bookingDay(info)):''):info[key]??'';
    }
    f.date.max=raw.checkin||today();
  }
  dlg.showModal();
}
document.querySelectorAll('[data-open]').forEach(b=>b.onclick=()=>openForm(b.dataset.open));
let toastTimer;
for(const dlg of document.querySelectorAll('dialog')){
  const form=dlg.querySelector('form'),actions=node('div',null,'row'),err=node('p',null,'error');
  const save=node('button',dlg.id==='closing'?'ยืนยันปิดเดือน':'บันทึก','primary');
  const cancel=button('ยกเลิก',()=>dlg.close());
  actions.append(cancel,save);
  err.setAttribute('role','alert');
  form.append(err,actions);
  dlg.oncancel=e=>{if(save.disabled)e.preventDefault()};
  form.onsubmit=async e=>{
    e.preventDefault();
    if(save.disabled || closed) return;
    const stamp=session;
    const data=Object.fromEntries(new FormData(form));
    save.disabled=cancel.disabled=true;
    err.textContent='กำลังบันทึก…';
    try{
      if(dlg.id==='closing'){
        await confirmClose(data);
      }else if(dlg.id==='expense'){
        if(expenseBefore && JSON.stringify(state.expenses[expenseId])!==JSON.stringify(expenseBefore)) throw Error('changed');
        const vatAmount=expenseBefore?.vatAmount??0;
        await api.saveExpense({...expenseBefore,date:data.date,category:data.category.trim(),type:data.type,
          amountBeforeVat:Math.round((Number(data.amount)-vatAmount)*100)/100,vatAmount,note:data.note.trim()},expenseId);
      }else if(dlg.id==='agoda'){
        if(agodaBefore!==report.agodaEarnings) throw Error('changed');
        await api.setAgodaEarnings(month,data.amount===''?null:Number(data.amount));
      }else{
        const details={};
        for(const [key,value] of Object.entries(data)){
          if(!value.trim()) continue;
          if(key==='date') details.createdAt=Date.parse(value+'T00:00:00+07:00');
          else details[key]=['commission','fee'].includes(key)?Number(value):value.trim();
        }
        await saveDetails(activeId,details);
      }
      if(session!==stamp) return;
      dlg.close();
      $('toast').textContent='บันทึกแล้ว';
      $('toast').hidden=false;
      clearTimeout(toastTimer);
      toastTimer=setTimeout(()=>$('toast').hidden=true,2200);
    }catch(error){
      err.textContent=error.message==='changed'?'ยอดเปลี่ยนแปลง กรุณาปิดหน้าต่างนี้และตรวจสอบข้อมูลอีกครั้ง':
        error.message==='closed'?'เดือนนี้ปิดแล้ว':'บันทึกไม่สำเร็จ โปรดตรวจสอบข้อมูล สิทธิ์ และการเชื่อมต่อ';
    }finally{
      save.disabled=cancel.disabled=false;
    }
  };
}

function lock(message){
  session++;
  stops.forEach(stop=>stop());
  stops=[];
  for(const dlg of document.querySelectorAll('dialog')) {dlg.close();dlg.querySelector('form').reset()}
  if(!$main.hidden) location.reload();
  $main.hidden=true;
  $('gate').hidden=false;
  $('gate').textContent=message;
  state={};bookings={};report=null;
}
async function connect(){
  if(!demo && (location.protocol!=='https:'||['localhost','127.0.0.1','[::1]'].includes(location.hostname)))
    return lock('เปิดตัวอย่างผ่าน node preview.mjs หรือเข้าสู่ระบบผ่านปฏิทินบน HTTPS');
  const cfg=demo?{projectId:'demo-z2chic',databaseURL:'https://demo-z2chic-default-rtdb.firebaseio.com'}:
    JSON.parse(localStorage.getItem('fb_config')||'null');
  if(!cfg?.databaseURL) return lock('ตั้งค่า Firebase และเข้าสู่ระบบในปฏิทินก่อนเปิดรายงาน');
  const base='https://www.gstatic.com/firebasejs/10.12.2/firebase-';
  const {initializeApp}=await import(base+'app.js');
  const sdk=await import(base+'database.js');
  const app=initializeApp(cfg);
  const db=sdk.getDatabase(app);
  function subscribe(){
    const stamp=session;
    const paths=['expenses','agoda_earnings','room_closures','report_details','bookings','monthly_summary'];
    api=financeData(db,sdk);
    saveDetails=(id,data)=>sdk.set(sdk.ref(db,'report_details/'+id),data);
    const fail=()=>{if(session===stamp)lock('ไม่สามารถเปิดรายงานได้ กรุณาตรวจสอบสิทธิ์เจ้าของและการเชื่อมต่อ')};
    function watch(path){
      stops.push(sdk.onValue(sdk.ref(db,path),snap=>{
        if(stamp!==session) return;
        const first=!Object.hasOwn(state,path);
        state[path]=snap.val()??{};
        if(first && path==='expenses') paths.slice(1).forEach(watch);
        if(paths.every(key=>Object.hasOwn(state,key))) {
          try{render()}catch(error){console.error(error);fail()}
        }
      },fail));
    }
    watch('expenses');
  }
  if(demo){
    $('environment').textContent='ข้อมูลตัวอย่าง · Emulator';
    $('calendar').hidden=true;
    sdk.connectDatabaseEmulator(db,'127.0.0.1',19004,{mockUserToken:{sub:'hotel',user_id:'hotel'}});
    subscribe();
  }else{
    const {getAuth,onAuthStateChanged,signOut}=await import(base+'auth.js');
    const auth=getAuth(app);
    $('logout').onclick=()=>signOut(auth);
    onAuthStateChanged(auth,user=>{
      authUser=user;
      lock(user?'กำลังโหลดรายงาน…':'เข้าสู่ระบบด้วยบัญชีเจ้าของที่หน้าปฏิทิน');
      $('logout').hidden=!user;
      if(user) subscribe();
    });
  }
}
connect().catch(()=>lock('เชื่อมต่อไม่ได้ กรุณาตรวจสอบการตั้งค่า Firebase และอินเทอร์เน็ต'));
