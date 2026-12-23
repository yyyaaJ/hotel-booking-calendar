// ===== จุดที่ต้องปรับให้ตรงกับที่พักและอีเมลจริง =====

// ห้องทั้งหมด (ลำดับในแต่ละประเภท = ลำดับที่ระบบจะเลือกจัดให้)
export const ROOMS = {
  'Pool View': ['101'],
  'Deluxe Pool View': ['102'],
  'Family Suite': ['201', '206', '207', '301', '306', '307', '401', '406', '407', '506', '507'],
  'Superior Room Twin': ['202', '203', '204', '205', '302', '303', '304', '305', '403'],
  'Superior Room': ['402', '501', '502', '503', '504', '505'],
  'Deluxe Room': ['404', '405'],
};

// [วันธรรมดา อา-พฤ, ศ-ส และวันหยุดนักขัตฤกษ์]
export const RATES = {
  'Superior Room': [650, 850],
  'Superior Room Twin': [650, 850],
  'Pool View': [1100, 1300],
  'Deluxe Pool View': [1200, 1400],
  'Family Suite': [1400, 1600],
  'Deluxe Room': [700, 900],
};

// ชื่อประเภทห้องใน Agoda -> ชื่อในระบบ (ตรวจจากบนลงล่าง ชื่อที่เฉพาะกว่าต้องอยู่ก่อน)
export const ROOM_TYPE_ALIASES = [
  [/deluxe.*pool/i, 'Deluxe Pool View'],
  [/pool\s*view/i, 'Pool View'],
  [/family/i, 'Family Suite'],
  [/superior.*twin|twin.*superior/i, 'Superior Room Twin'],
  [/superior/i, 'Superior Room'],
  [/deluxe/i, 'Deluxe Room'],
];

// ป้ายหัวข้อในเนื้ออีเมล (เพิ่มคำให้ตรงกับอีเมลจริง)
export const LABELS = {
  bookingId: ['Booking ID', 'Booking Number', 'Booking No.', 'หมายเลขการจอง'],
  name: ['Customer Name', 'Guest Name', 'Lead Guest', 'ชื่อผู้เข้าพัก'],
  firstName: ['Customer First Name'],
  lastName: ['Customer Last Name'],
  phone: ['Phone', 'Telephone', 'เบอร์โทร'],
  checkin: ['Check-in', 'Check in', 'Arrival', 'เช็คอิน'],
  checkout: ['Check-out', 'Check out', 'Departure', 'เช็คเอาท์'],
  roomType: ['Room Type', 'ประเภทห้อง'],
  roomCount: ['No. of Rooms', 'Number of Rooms', 'จำนวนห้อง'],
  adults: ['No. of Adults', 'Adults', 'ผู้ใหญ่'],
  children: ['No. of Children', 'Children', 'เด็ก'],
  extrabed: ['No. of Extra Beds', 'Extra Beds'],
  total: ['Net Rate', 'Total Price', 'Total Amount', 'ยอดรวม'],
};

// ดูจาก "หัวเรื่อง" เท่านั้น เพราะเนื้ออีเมลยืนยันมักมีคำว่า Cancellation Policy
export const SUBJECT_PATTERNS = {
  cancel: /cancel+(ed|ation)|ยกเลิก/i,
  modify: /amend|modif|change[ds]?\b|แก้ไข|เปลี่ยนแปลง/i,
  new: /confirm|new booking|ยืนยัน|การจองใหม่/i,
};

export const AGODA_COLOR = '#ff7b00';
