'use strict';
/*
 * SMART STORE PRO v2 — مولّد أوامر ESC/POS الحقيقية (طابعات حرارية 80mm)
 * يبني تدفق بايتات فعلي: تهيئة، محاذاة، عريض، باركود CODE128، QR، قصّ، ركلة درج.
 * النص العربي يُرمَّز CP1256 (مدعوم في أغلب طابعات السوق العربية)؛
 * للعربية المثالية بصرياً يوجد أيضاً مسار طباعة المتصفح/التعريف في واجهة الكاشير.
 */
const CP1256_AR = {
  'ا': 0xC7, 'أ': 0xC3, 'إ': 0xC5, 'آ': 0xC2, 'ب': 0xC8, 'ت': 0xCA, 'ة': 0xC9,
  'ث': 0xCB, 'ج': 0xCC, 'ح': 0xCD, 'خ': 0xCE, 'د': 0xCF, 'ذ': 0xD0, 'ر': 0xD1,
  'ز': 0xD2, 'س': 0xD3, 'ش': 0xD4, 'ص': 0xD5, 'ض': 0xD6, 'ط': 0xD7, 'ظ': 0xD8,
  'ع': 0xD9, 'غ': 0xDA, 'ف': 0xDD, 'ق': 0xDE, 'ك': 0xDF, 'ل': 0xE1, 'م': 0xE3,
  'ن': 0xE4, 'ه': 0xE5, 'و': 0xE6, 'ى': 0xEC, 'ي': 0xED, 'ئ': 0xDF, 'ؤ': 0xDC,
  'ـ': 0xE0, '،': 0xA1, '؛': 0xBA, '؟': 0xBF,
};
function encodeText(str) {
  const bytes = [];
  for (const ch of String(str)) {
    const code = ch.codePointAt(0);
    if (code < 0x80) bytes.push(code);
    else if (CP1256_AR[ch] !== undefined) bytes.push(CP1256_AR[ch]);
    else if (code >= 0x660 && code <= 0x669) bytes.push(0x30 + (code - 0x660)); // أرقام عربية -> غربية
    else bytes.push(0x3F);
  }
  return Buffer.from(bytes);
}

class EscPos {
  constructor(width = 42) { this.width = width; this.parts = [Buffer.from([0x1B, 0x40])]; }
  raw(...bytes) { this.parts.push(Buffer.from(bytes.flat())); return this; }
  codeTableArabic() { return this.raw(0x1B, 0x74, 22); } // ESC t 22: CP1256 في أغلب الطابعات المتوافقة
  align(mode) { return this.raw(0x1B, 0x61, { left: 0, center: 1, right: 2 }[mode] ?? 0); }
  bold(on = true) { return this.raw(0x1B, 0x45, on ? 1 : 0); }
  size(w = 1, h = 1) { return this.raw(0x1D, 0x21, ((w - 1) << 4) | (h - 1)); }
  line(str = '') { this.parts.push(encodeText(str)); return this.raw(0x0A); }
  hr(ch = '-') { return this.line(ch.repeat(this.width)); }
  row(left, right) {
    const l = String(left), r = String(right);
    const space = Math.max(1, this.width - l.length - r.length);
    return this.line(l + ' '.repeat(space) + r);
  }
  feed(n = 1) { return this.raw(0x1B, 0x64, n); }
  cut() { return this.raw(0x1D, 0x56, 0x42, 0x03); }
  drawer() { return this.raw(0x1B, 0x70, 0x00, 0x19, 0xFA); } // ESC p 0: ركلة درج النقد
  barcode(data, height = 70) {
    const d = encodeText(data);
    this.raw(0x1D, 0x68, height, 0x1D, 0x77, 2, 0x1D, 0x48, 2, 0x1D, 0x6B, 0x49, d.length);
    this.parts.push(d); return this.raw(0x0A);
  }
  qr(data, size = 6) {
    const d = encodeText(data); const len = d.length + 3;
    this.raw(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x43, size);
    this.raw(0x1D, 0x28, 0x6B, len & 0xFF, (len >> 8) & 0xFF, 0x31, 0x50, 0x30);
    this.parts.push(d);
    return this.raw(0x1D, 0x28, 0x6B, 0x03, 0x00, 0x31, 0x51, 0x30);
  }
  build() { return Buffer.concat(this.parts); }
}

const fmt = (cents) => (cents / 100).toLocaleString('fr-DZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function buildReceipt({ store, sale, items, cashierName, customerName }) {
  const p = new EscPos(42);
  p.codeTableArabic();
  p.align('center').size(2, 2).bold(true).line(store.store_name || 'SMART STORE PRO').size(1, 1).bold(false);
  if (store.store_address) p.line(store.store_address);
  if (store.store_phone) p.line('Tel: ' + store.store_phone);
  if (store.store_rc || store.store_nif) p.line(`RC: ${store.store_rc || '-'}  NIF: ${store.store_nif || '-'}`);
  p.hr('=');
  p.align('left');
  p.row('Facture / فاتورة:', sale.invoice_no);
  p.row('Date:', new Date(sale.created_at.replace(' ', 'T')).toLocaleString('fr-DZ'));
  p.row('Caissier:', cashierName || '');
  if (customerName) p.row('Client:', customerName);
  p.hr();
  p.row('Article            Qte x Prix', 'Total');
  p.hr();
  for (const it of items) {
    p.line(String(it.name_snapshot).slice(0, 42));
    p.row(`  ${it.qty} x ${fmt(it.price_cents)}`, fmt(it.total_cents));
  }
  p.hr();
  if (sale.discount_cents > 0) p.row('Remise / تخفيض:', '-' + fmt(sale.discount_cents));
  p.bold(true).size(1, 2).row('TOTAL / المجموع:', fmt(sale.total_cents) + ' DA').size(1, 1).bold(false);
  if (sale.pay_type === 'credit') p.align('center').bold(true).line('*** VENTE A CREDIT / بيع بالدين ***').bold(false).align('left');
  else {
    p.row('Paye / المدفوع:', fmt(sale.paid_cents));
    p.row('Monnaie / الباقي:', fmt(sale.change_cents));
  }
  p.hr('=');
  p.align('center').line(store.receipt_footer || 'Merci de votre visite — شكراً على زيارتكم');
  p.barcode(sale.invoice_no);
  p.feed(2).cut();
  return p.build();
}

function buildTestPage(store) {
  const p = new EscPos(42);
  p.codeTableArabic();
  p.align('center').size(2, 2).bold(true).line('TEST PRINT').size(1, 1).bold(false);
  p.line(store.store_name || 'SMART STORE PRO');
  p.line('SMART STORE PRO v2 — EL GOLEA DEV');
  p.hr('=').align('left');
  p.row('Article test', '1 250,00');
  p.row('TOTAL', '1 250,00 DA');
  p.hr('=').align('center').line('Imprimante OK — الطابعة تعمل');
  p.feed(3).cut();
  return p.build();
}

function drawerKick() { return new EscPos().drawer().build(); }

module.exports = { EscPos, buildReceipt, buildTestPage, drawerKick, fmt };
