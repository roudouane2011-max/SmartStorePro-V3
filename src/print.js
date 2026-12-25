'use strict';
/*
 * SMART STORE PRO v2 — قنوات إرسال الطباعة (حقيقية، لا محاكاة)
 *  tcp   : طابعة شبكية على المنفذ 9100
 *  share : مسار مشاركة ويندوز لطابعة مشتركة (RAW) — يُكتب مباشرة إلى المسار
 *  file  : حفظ ملف الأوامر في data/print-jobs (معاينة/تصحيح فقط)
 */
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { getSetting, DATA_DIR } = require('./db');

function sendPrint(buffer) {
  const mode = getSetting('printer_mode', 'file');
  return new Promise((resolve, reject) => {
    if (mode === 'tcp') {
      const host = getSetting('printer_host', '127.0.0.1');
      const port = parseInt(getSetting('printer_port', '9100'), 10);
      const sock = net.createConnection({ host, port }, () => { sock.end(buffer, () => resolve({ mode, host, port })); });
      sock.setTimeout(5000);
      sock.on('timeout', () => { sock.destroy(); reject(new Error('انتهت مهلة الاتصال بالطابعة')); });
      sock.on('error', (e) => reject(new Error('تعذر الاتصال بالطابعة: ' + e.message)));
    } else if (mode === 'share') {
      const target = getSetting('printer_share', '');
      if (!target) return reject(new Error('مسار الطابعة المشتركة غير مضبوط في الإعدادات'));
      try { fs.writeFileSync(target, buffer); resolve({ mode, target }); }
      catch (e) { reject(new Error('تعذر الكتابة إلى الطابعة المشتركة: ' + e.message)); }
    } else {
      const dir = path.join(DATA_DIR, 'print-jobs');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `job-${Date.now()}.escpos`);
      fs.writeFileSync(file, buffer);
      resolve({ mode, file });
    }
  });
}
module.exports = { sendPrint };
