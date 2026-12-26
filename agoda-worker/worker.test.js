import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyAgodaSubject, parseAgodaEmail } from './parser.js';
import { applyEvent, calcTotal, overlaps } from './booking.js';

const body = `Booking ID: 123456789
Customer First Name: Somchai
Customer Last Name: Jaidee
Check-in
24-Dec-2026
Check-out: December 26, 2026
Room Type: Deluxe Pool View
No. of Adults: 2
Total Price: THB 2,800.00
Cancellation Policy: free`;
const ev = (over = {}) => ({ ...parseAgodaEmail({ subject: 'Booking Confirmation', text: body }),
  eventAt: 1000, contentHash: 'a', ...over });

test('first email for a legacy phone ID applies cancellation or amendment exactly once', () => {
  const old = { manual: { room: '502', phone: '123456789', checkin: '2026-12-24', checkout: '2026-12-26' } };
  const cancel = ev({ action: 'cancel' });
  const out = applyEvent(old, cancel);
  assert.equal(out.result.outcome, 'cancelled');
  assert.equal(out.bookings.manual.status, 'cancelled');
  assert.equal(out.bookings.manual.version, 1);
  assert.equal(applyEvent(out.bookings, cancel).result.outcome, 'ignored_already_cancelled');
  const changed = applyEvent(old, ev({action: 'modify'}));
  assert.equal(changed.bookings.manual.status, 'modified');
  assert.equal(changed.bookings.manual.room, '102');
  const linked = applyEvent(old, ev());
  assert.equal(linked.bookings.manual.status, 'confirmed');
  assert.equal(linked.bookings.manual.room, '502');
  assert.equal(applyEvent(linked.bookings, ev({action: 'cancel', eventAt: 999})).result.outcome, 'ignored_stale');
  const unrelated = { manual: { ...old.manual, externalBookingId: '999999999' } };
  assert.deepEqual(applyEvent(unrelated, cancel).bookings.manual, unrelated.manual);
});

test('parser', () => {
  const e = ev();
  assert.deepEqual([e.action, e.type, e.checkin, e.checkout, e.total, e.name],
    ['new', 'Deluxe Pool View', '2026-12-24', '2026-12-26', 2800, 'Somchai Jaidee']);
});

test('only booking confirmation, amendment, and cancellation subjects are supported', () => {
  assert.equal(classifyAgodaSubject('Booking Confirmation'), 'new');
  assert.equal(classifyAgodaSubject('Amended Booking Confirmation'), 'modify');
  assert.equal(classifyAgodaSubject('Booking ID 987654321 - CANCELLED'), 'cancel');
  assert.equal(classifyAgodaSubject('Commercial Invoice from Agoda'), null);
});

test('Agoda bilingual amended confirmation table', () => {
  const text = `Booking ID 987654321
Customer First Name ชื่อลูกค้า Sample Customer Last Name นามสกุลลูกค้า Guest
Country of Residence Thailand Check-in เช็คอิน 26-Dec-2026 (26-12-2026) Check-out เช็คเอาท์ 27-Dec-2026 (27-12-2026)
Room Type
ประเภทห้อง No. of Rooms
จำนวนห้องพัก Occupancy
ผู้เข้าพัก No. of Extra Bed
จำนวนเตียงเสริม : Superior Room Twin 1 2 Adults 0`;
  const result = parseAgodaEmail({ subject: 'แก้ไขการจอง - Booking ID 987654321', text });
  assert.deepEqual([result.action, result.type, result.checkin, result.checkout, result.roomCount, result.name],
    ['modify', 'Superior Room Twin', '2026-12-26', '2026-12-27', 1, 'Sample Guest']);
});

test('เช็คเอาท์ชนเช็คอินไม่ถือว่าทับ', () => {
  assert.equal(overlaps({ checkin: '2026-01-01', checkout: '2026-01-02' }, { checkin: '2026-01-02', checkout: '2026-01-03' }), false);
});

test('ราคา: พฤ + ศ', () => assert.equal(calcTotal('Deluxe Pool View', '2026-12-24', '2026-12-26'), 2600));

test('อีเมลซ้ำไม่สร้างรายการใหม่ / ห้องเต็ม = pending_review', () => {
  const a = applyEvent(null, ev());
  const b = applyEvent(a.bookings, ev());
  assert.equal(b.result.outcome, 'ignored_duplicate');
  assert.equal(Object.keys(b.bookings).length, 1);
  const c = applyEvent(b.bookings, ev({ externalBookingId: '999999' }));
  assert.equal(c.result.outcome, 'pending_review');
  assert.equal(c.bookings.agoda_999999.room, '');
});

test('modify / cancel / อีเมลเก่ามาช้า', () => {
  const a = applyEvent(null, ev());
  const m = applyEvent(a.bookings, ev({ action: 'modify', checkout: '2026-12-27', eventAt: 2000 }));
  assert.equal(m.bookings.agoda_123456789.status, 'modified');
  assert.equal(m.bookings.agoda_123456789.room, '102');
  const stale = applyEvent(m.bookings, ev({ action: 'modify', eventAt: 1500 }));
  assert.equal(stale.result.outcome, 'ignored_stale');
  const x = applyEvent(m.bookings, ev({ action: 'cancel', eventAt: 3000 }));
  assert.equal(x.bookings.agoda_123456789.status, 'cancelled');
});

test('ยกเลิกมาก่อน แล้วใบจองตามมา', () => {
  const x = applyEvent(null, ev({ action: 'cancel', eventAt: 3000 }));
  assert.equal(applyEvent(x.bookings, ev()).result.outcome, 'ignored_already_cancelled');
});

test('หลายห้อง', () => {
  const r = applyEvent(null, ev({ type: 'Deluxe Room', roomCount: 2 }));
  assert.deepEqual(Object.values(r.bookings).map((b) => b.room), ['404', '405']);
});

test('one-room inventory rejects overlap with numeric room values and invalid legacy dates', () => {
  const overlapping = {
    manual_1: { room: 101, type: 'Pool View', checkin: '2026-12-24', checkout: '2026-12-26', status: 'confirmed' },
  };
  const blocked = applyEvent(overlapping, ev({
    externalBookingId: '987654321', type: 'Pool View', checkin: '2026-12-25', checkout: '2026-12-27',
  }));
  assert.equal(blocked.result.outcome, 'pending_review');
  assert.equal(blocked.bookings.agoda_987654321.room, '');

  const legacy = {
    manual_2: { room: 'Room 101', type: 'Pool View', checkin: '24/12/2026', checkout: '26/12/2026', status: 'confirmed' },
  };
  const uncertain = applyEvent(legacy, ev({
    externalBookingId: '987654322', type: 'Pool View', checkin: '2026-12-25', checkout: '2026-12-27',
  }));
  assert.equal(uncertain.result.outcome, 'pending_review');
  assert.equal(uncertain.bookings.agoda_987654322.room, '');
});


test('bilingual King room table separates rooms, adults, children and ages', () => {
  const text = body.replace('Room Type: Deluxe Pool View', `Room Type
ประเภทห้อง No. of Rooms
จำนวนห้องพัก Occupancy
ผู้เข้าพัก Children’s age
อายุเด็ก No. of Extra Bed
จำนวนเตียงเสริม : Superior Room King 2 4 Adults, 2 Children 7,8 0`);
  const event = parseAgodaEmail({subject:'Booking Confirmation',text});
  assert.equal(event.roomCount,2);
  assert.equal(event.guests,6);
  const first = applyEvent({},ev(event));
  const records = Object.values(first.bookings);
  assert.deepEqual(records.map(b=>b.guests),[3,3]);
  assert.equal(new Set(records.map(b=>b.room)).size,2);
  assert.equal(Object.keys(applyEvent(first.bookings,ev(event)).bookings).length,2);
  assert.throws(()=>parseAgodaEmail({subject:'Booking Confirmation',text:text.replace('2 4 Adults','4 Adults')}));
});
import { ROOMS } from './config.js';
test('booked type wins over conflicting requests for new and amended bookings', () => {
  for (const [bed, other, type] of [['King','Twin','Superior Room'],['Twin','King','Superior Room Twin']]) {
    for (const subject of ['Booking Confirmation','Amended Booking Confirmation']) {
      for (const room of ['Room Type: Superior Room '+bed,
        'Room Type\nประเภทห้อง No. of Rooms\nจำนวนห้องพัก Occupancy\nจำนวนเตียงเสริม : Superior Room '+bed+' 1 2 Adults 0']) {
        const text = body.replace(/Room Type:.*/, room+'\nSpecial Requests: Superior Room '+other);
        const e = parseAgodaEmail({subject,text});
        assert.equal(e.type,type);
        const event = ev(e);
        const result = applyEvent({},event);
        assert.ok(ROOMS[type].includes(Object.values(result.bookings)[0].room));
        const closed = Object.fromEntries(ROOMS[type].map(n=>[n,true]));
        assert.equal(applyEvent({},event,{closed}).result.outcome,'pending_review');
      }
    }
  }
  assert.throws(()=>parseAgodaEmail({subject:'Booking Confirmation',
    text:body.replace(/Room Type:.*/, 'Room Type: Unknown\nSpecial Requests: Superior Room Twin')}));
});
