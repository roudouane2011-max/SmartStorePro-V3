'use strict';
/* SMART STORE PRO v2 — الخادم الرئيسي (Node مدمج فقط، بلا أي اعتماديات) — EL GOLEA DEV */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { db, getSetting, setSetting, allSettings, audit, nextInvoiceNo, seedDemo } = require('./src/db');
const auth = require('./src/auth');
const licence = require('./src/licence');
const escpos = require('./src/escpos');
const { sendPrint } = require('./src/print');
const backup = require('./src/backup');

const PORT = process.env.PORT || 3003;
const PUBLIC = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}
function parseBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch (e) { reject(new Error('JSON غير صالح')); } });
    req.on('error', reject);
  });
}
const cents = (v) => Math.round(Number(v) || 0); // المبالغ بالسنتيم دائماً
function finiteNumber(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
const validCents = (v) => { const n = finiteNumber(v); return n !== null && Number.isSafeInteger(n) && n >= 0; };
const validQty = (v, allowZero = false) => { const n = finiteNumber(v); return n !== null && n <= 1e9 && (allowZero ? n >= 0 : n > 0); };

function requireUser(req, res) {
  const user = auth.userFromToken(auth.tokenFromReq(req));
  if (!user) { sendJson(res, 401, { error: 'يجب تسجيل الدخول' }); return null; }
  return user;
}
function requireAdmin(req, res) {
  const user = requireUser(req, res);
  if (!user) return null;
  if (user.role !== 'admin') { sendJson(res, 403, { error: 'صلاحية مدير مطلوبة' }); return null; }
  return user;
}
function licenceGate(req, res) {
  const st = licence.licenceStatus();
  if (!licence.salesAllowed(st)) {
    sendJson(res, 423, { error: 'الترخيص غير فعّال — البيع متوقف. فعّل الترخيص من الإعدادات.', licence: st });
    return false;
  }
  return true;
}
function currentSession(userId) {
  return db.prepare("SELECT * FROM cash_sessions WHERE user_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(userId);
}
function ensureSession(userId) {
  let s = currentSession(userId);
  if (!s) {
    const id = db.prepare('INSERT INTO cash_sessions (user_id, opening_cents) VALUES (?, 0)').run(userId).lastInsertRowid;
    s = db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(id);
  }
  return s;
}
function stripCosts(rows, user) {
  if (user.role === 'admin') return rows;
  return rows.map((r) => { const c = { ...r }; delete c.cost_cents; return c; });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const M = req.method;
  try {
    // ================= الإعداد الأول =================
    if (p === '/api/setup/status' && M === 'GET') {
      const n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
      return sendJson(res, 200, { needs_setup: n === 0 });
    }
    if (p === '/api/setup' && M === 'POST') {
      const n = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
      if (n > 0) return sendJson(res, 409, { error: 'تم الإعداد مسبقاً' });
      const b = await parseBody(req);
      if (!b.admin_name || !b.admin_username || !b.admin_password || b.admin_password.length < 4)
        return sendJson(res, 400, { error: 'بيانات المدير ناقصة أو كلمة المرور قصيرة (4 أحرف فأكثر)' });
      for (const k of ['store_name', 'store_address', 'store_phone', 'store_rc', 'store_nif', 'receipt_footer'])
        if (b[k] !== undefined) setSetting(k, b[k]);
      setSetting('printer_mode', 'file');
      const uid = auth.createUser(b.admin_name, b.admin_username, b.admin_password, 'admin');
      if (b.demo) seedDemo();
      audit(uid, 'setup', 'الإعداد الأول للنظام');
      return sendJson(res, 200, { ok: true });
    }

    // ================= التوثيق =================
    if (p === '/api/auth/login' && M === 'POST') {
      const b = await parseBody(req);
      const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(String(b.username || '').toLowerCase().trim());
      if (!u || !auth.verifyPassword(b.password || '', u.salt, u.pass_hash))
        return sendJson(res, 401, { error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
      const token = auth.createSession(u.id);
      audit(u.id, 'login', u.username);
      res.setHeader('Set-Cookie', `ssp_session=${token}; HttpOnly; Path=/; Max-Age=${12 * 3600}; SameSite=Lax`);
      return sendJson(res, 200, { user: { id: u.id, name: u.name, username: u.username, role: u.role } });
    }
    if (p === '/api/auth/logout' && M === 'POST') {
      auth.destroySession(auth.tokenFromReq(req));
      res.setHeader('Set-Cookie', 'ssp_session=; HttpOnly; Path=/; Max-Age=0');
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/me' && M === 'GET') {
      const user = requireUser(req, res); if (!user) return;
      return sendJson(res, 200, { user, licence: licence.licenceStatus(), session: currentSession(user.id) || null });
    }

    // ================= المستخدمون (مدير) =================
    if (p === '/api/users' && M === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT id, name, username, role, active, created_at FROM users ORDER BY id').all());
    }
    if (p === '/api/users' && M === 'POST') {
      const admin = requireAdmin(req, res); if (!admin) return;
      const b = await parseBody(req);
      if (!b.name || !b.username || !b.password || b.password.length < 4) return sendJson(res, 400, { error: 'بيانات ناقصة' });
      try {
        const id = auth.createUser(b.name, b.username, b.password, b.role === 'admin' ? 'admin' : 'cashier');
        audit(admin.id, 'user_create', b.username);
        return sendJson(res, 200, { id });
      } catch (e) { return sendJson(res, 409, { error: 'اسم المستخدم مستعمل مسبقاً' }); }
    }
    if (p.startsWith('/api/users/') && M === 'PUT') {
      const admin = requireAdmin(req, res); if (!admin) return;
      const id = parseInt(p.split('/')[3], 10);
      const b = await parseBody(req);
      if (b.role) db.prepare('UPDATE users SET role = ? WHERE id = ?').run(b.role === 'admin' ? 'admin' : 'cashier', id);
      if (b.active !== undefined) db.prepare('UPDATE users SET active = ? WHERE id = ?').run(b.active ? 1 : 0, id);
      if (b.name) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(b.name, id);
      if (b.password) {
        const { hash, salt } = auth.hashPassword(b.password);
        db.prepare('UPDATE users SET pass_hash = ?, salt = ? WHERE id = ?').run(hash, salt, id);
      }
      audit(admin.id, 'user_update', String(id));
      return sendJson(res, 200, { ok: true });
    }

    // ================= التصنيفات =================
    if (p === '/api/categories' && M === 'GET') {
      if (!requireUser(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT * FROM categories ORDER BY sort, id').all());
    }
    if (p === '/api/categories' && M === 'POST') {
      const user = requireUser(req, res); if (!user) return;
      const b = await parseBody(req);
      const id = db.prepare('INSERT INTO categories (name, icon, color) VALUES (?, ?, ?)').run(b.name, b.icon || 'category', b.color || '#0E7C7B').lastInsertRowid;
      return sendJson(res, 200, { id });
    }
    if (p.startsWith('/api/categories/') && M === 'DELETE') {
      if (!requireAdmin(req, res)) return;
      db.prepare('DELETE FROM categories WHERE id = ?').run(parseInt(p.split('/')[3], 10));
      return sendJson(res, 200, { ok: true });
    }

    // ================= المنتجات =================
    if (p === '/api/products' && M === 'GET') {
      const user = requireUser(req, res); if (!user) return;
      const q = url.searchParams.get('q') || '';
      const cat = url.searchParams.get('category');
      const low = url.searchParams.get('low');
      let sql = 'SELECT pr.*, c.name AS category_name FROM products pr LEFT JOIN categories c ON c.id = pr.category_id WHERE pr.active = 1';
      const args = [];
      if (q) { sql += ' AND (pr.name LIKE ? OR pr.barcode LIKE ?)'; args.push('%' + q + '%', '%' + q + '%'); }
      if (cat) { sql += ' AND pr.category_id = ?'; args.push(parseInt(cat, 10)); }
      if (low) sql += ' AND pr.stock_qty <= pr.min_stock';
      sql += ' ORDER BY pr.name LIMIT 500';
      return sendJson(res, 200, stripCosts(db.prepare(sql).all(...args), user));
    }
    if (p.startsWith('/api/products/barcode/') && M === 'GET') {
      const user = requireUser(req, res); if (!user) return;
      const code = decodeURIComponent(p.split('/')[4]);
      const row = db.prepare('SELECT * FROM products WHERE barcode = ? AND active = 1').get(code);
      if (!row) return sendJson(res, 404, { error: 'منتج غير موجود لهذا الباركود' });
      return sendJson(res, 200, stripCosts([row], user)[0]);
    }
    if (p === '/api/products' && M === 'POST') {
      const user = requireAdmin(req, res); if (!user) return;
      const b = await parseBody(req);
      if (!b.name) return sendJson(res, 400, { error: 'اسم المنتج مطلوب' });
      if (!validCents(b.cost_cents) || !validCents(b.price_cents) || cents(b.price_cents) <= 0 ||
          !validQty(b.stock_qty, true) || !validQty(b.min_stock ?? 0, true))
        return sendJson(res, 400, { error: 'بيانات السعر أو التكلفة أو المخزون غير صالحة' });
      db.exec('BEGIN IMMEDIATE');
      try {
        const id = db.prepare(`INSERT INTO products (barcode, name, category_id, cost_cents, price_cents, stock_qty, unit, min_stock)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(b.barcode || null, b.name, b.category_id || null, cents(b.cost_cents), cents(b.price_cents), Number(b.stock_qty) || 0, b.unit || 'قطعة', Number(b.min_stock) || 0).lastInsertRowid;
        if (Number(b.stock_qty)) db.prepare("INSERT INTO stock_movements (product_id, type, qty_delta, ref, user_id) VALUES (?, 'adjust', ?, 'رصيد افتتاحي', ?)").run(id, Number(b.stock_qty), user.id);
        audit(user.id, 'product_create', b.name);
        db.exec('COMMIT');
        return sendJson(res, 200, { id });
      } catch (e) { db.exec('ROLLBACK'); return sendJson(res, 409, { error: 'تعذر إنشاء المنتج؛ تحقق من الباركود والتصنيف' }); }
    }
    if (p.startsWith('/api/products/') && M === 'PUT') {
      const user = requireAdmin(req, res); if (!user) return;
      const id = parseInt(p.split('/')[3], 10);
      const b = await parseBody(req);
      const old = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
      if (!old) return sendJson(res, 404, { error: 'غير موجود' });
      if ((b.cost_cents !== undefined && !validCents(b.cost_cents)) ||
          (b.price_cents !== undefined && (!validCents(b.price_cents) || cents(b.price_cents) <= 0)) ||
          (b.min_stock !== undefined && !validQty(b.min_stock, true)))
        return sendJson(res, 400, { error: 'بيانات السعر أو التكلفة أو المخزون غير صالحة' });
      const newPrice = b.price_cents !== undefined ? cents(b.price_cents) : old.price_cents;
      db.prepare(`UPDATE products SET barcode = ?, name = ?, category_id = ?, cost_cents = ?, price_cents = ?, unit = ?, min_stock = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(b.barcode ?? old.barcode, b.name ?? old.name, b.category_id ?? old.category_id,
             b.cost_cents !== undefined ? cents(b.cost_cents) : old.cost_cents,
             newPrice, b.unit ?? old.unit, b.min_stock !== undefined ? Number(b.min_stock) : old.min_stock, id);
      if (old.price_cents !== newPrice) audit(user.id, 'price_change', `${old.name}: ${old.price_cents} -> ${newPrice}`);
      return sendJson(res, 200, { ok: true });
    }
    if (p.startsWith('/api/products/') && M === 'DELETE') {
      const admin = requireAdmin(req, res); if (!admin) return;
      db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(parseInt(p.split('/')[3], 10));
      return sendJson(res, 200, { ok: true });
    }
    if (p.match(/^\/api\/products\/\d+\/adjust$/) && M === 'POST') {
      const user = requireAdmin(req, res); if (!user) return;
      const id = parseInt(p.split('/')[3], 10);
      const b = await parseBody(req);
      const delta = finiteNumber(b.qty_delta);
      if (delta === null || !delta || Math.abs(delta) > 1e9) return sendJson(res, 400, { error: 'كمية غير صالحة' });
      db.exec('BEGIN IMMEDIATE');
      try {
        const updated = db.prepare('UPDATE products SET stock_qty = stock_qty + ? WHERE id = ? AND stock_qty + ? >= 0').run(delta, id, delta);
        if (!updated.changes) throw new Error('المنتج غير موجود أو سيصبح المخزون سالباً');
        db.prepare("INSERT INTO stock_movements (product_id, type, qty_delta, ref, user_id) VALUES (?, 'adjust', ?, ?, ?)").run(id, delta, b.reason || 'تسوية يدوية', user.id);
        audit(user.id, 'stock_adjust', `منتج ${id}: ${delta}`);
        db.exec('COMMIT');
        return sendJson(res, 200, { ok: true });
      } catch (e) { db.exec('ROLLBACK'); return sendJson(res, 400, { error: e.message }); }
    }
    if (p.match(/^\/api\/products\/\d+\/movements$/) && M === 'GET') {
      if (!requireUser(req, res)) return;
      const id = parseInt(p.split('/')[3], 10);
      return sendJson(res, 200, db.prepare('SELECT * FROM stock_movements WHERE product_id = ? ORDER BY id DESC LIMIT 100').all(id));
    }

    // ================= المبيعات =================
    if (p === '/api/sales' && M === 'POST') {
      const user = requireUser(req, res); if (!user) return;
      if (!licenceGate(req, res)) return;
      const b = await parseBody(req);
      if (!Array.isArray(b.items) || !b.items.length) return sendJson(res, 400, { error: 'سلة فارغة' });
      db.exec('BEGIN IMMEDIATE');
      try {
        let subtotal = 0;
        const lines = [];
        for (const it of b.items) {
          const prod = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1').get(parseInt(it.product_id, 10));
          if (!prod) throw new Error('منتج غير موجود: ' + it.product_id);
          if (!validQty(it.qty)) throw new Error('كمية غير صالحة');
          const qty = finiteNumber(it.qty);
          const total = Math.round(prod.price_cents * qty);
          if (!Number.isSafeInteger(total) || total < 0) throw new Error('قيمة بند غير صالحة');
          subtotal += total;
          if (!Number.isSafeInteger(subtotal)) throw new Error('إجمالي الفاتورة كبير جداً');
          lines.push({ prod, qty, total });
        }
        if (b.discount_cents !== undefined && !validCents(b.discount_cents)) throw new Error('الخصم غير صالح');
        const discount = cents(b.discount_cents);
        if (discount > subtotal) throw new Error('الخصم يتجاوز قيمة الفاتورة');
        const total = subtotal - discount;
        const payType = ['cash', 'credit', 'mixed'].includes(b.pay_type) ? b.pay_type : 'cash';
        let paid = 0, creditPart = 0;
        if (payType === 'cash') paid = cents(b.paid_cents ?? total);
        else if (payType === 'credit') creditPart = total;
        else {
          if (!validCents(b.paid_cents)) throw new Error('تقسيم دفع غير صالح');
          paid = cents(b.paid_cents); creditPart = total - paid;
          if (creditPart < 0) throw new Error('تقسيم دفع غير صالح');
        }
        if (payType === 'cash' && (!validCents(b.paid_cents ?? total) || paid < total)) throw new Error('المبلغ المدفوع غير صالح أو أقل من المجموع');
        let customer = null;
        if (creditPart > 0) {
          if (!b.customer_id) throw new Error('البيع بالدين يتطلب اختيار زبون');
          customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(parseInt(b.customer_id, 10));
          if (!customer) throw new Error('زبون غير موجود');
          if (customer.credit_limit_cents > 0 && customer.balance_cents + creditPart > customer.credit_limit_cents)
            throw new Error('تجاوز السقف الائتماني للزبون');
        }
        const change = payType === 'cash' ? paid - total : 0;
        const session = ensureSession(user.id);
        const invoiceNo = nextInvoiceNo();
        const saleId = db.prepare(`INSERT INTO sales (invoice_no, user_id, session_id, customer_id, pay_type, subtotal_cents, discount_cents, total_cents, paid_cents, change_cents)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(invoiceNo, user.id, session.id, customer ? customer.id : null, payType, subtotal, discount, total, paid, change).lastInsertRowid;
        const insItem = db.prepare('INSERT INTO sale_items (sale_id, product_id, name_snapshot, price_cents, cost_cents, qty, total_cents) VALUES (?, ?, ?, ?, ?, ?, ?)');
        const decStock = db.prepare('UPDATE products SET stock_qty = stock_qty - ? WHERE id = ? AND stock_qty >= ?');
        const insMove = db.prepare("INSERT INTO stock_movements (product_id, type, qty_delta, ref, user_id) VALUES (?, 'sale', ?, ?, ?)");
        for (const l of lines) {
          insItem.run(saleId, l.prod.id, l.prod.name, l.prod.price_cents, l.prod.cost_cents, l.qty, l.total);
          const stockUpdate = decStock.run(l.qty, l.prod.id, l.qty);
          if (!stockUpdate.changes) throw new Error(`المخزون غير كافٍ للمنتج: ${l.prod.name}`);
          insMove.run(l.prod.id, -l.qty, invoiceNo, user.id);
        }
        if (creditPart > 0) {
          db.prepare('UPDATE customers SET balance_cents = balance_cents + ? WHERE id = ?').run(creditPart, customer.id);
          db.prepare("INSERT INTO debts_ledger (customer_id, type, amount_cents, sale_id, user_id) VALUES (?, 'debt', ?, ?, ?)").run(customer.id, creditPart, saleId, user.id);
        }
        const cashIn = payType === 'credit' ? 0 : (payType === 'mixed' ? paid : total);
        if (cashIn > 0) db.prepare("INSERT INTO cash_movements (session_id, type, amount_cents, ref, user_id) VALUES (?, 'sale', ?, ?, ?)").run(session.id, cashIn, invoiceNo, user.id);
        db.exec('COMMIT');
        audit(user.id, 'sale', `${invoiceNo} — ${total}`);
        const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
        return sendJson(res, 200, { sale });
      } catch (e) {
        db.exec('ROLLBACK');
        return sendJson(res, 400, { error: e.message });
      }
    }
    if (p === '/api/sales' && M === 'GET') {
      const user = requireUser(req, res); if (!user) return;
      const from = url.searchParams.get('from') || '0000-01-01';
      const to = url.searchParams.get('to') || '9999-12-31';
      const rows = db.prepare(`SELECT s.*, u.name AS cashier, c.name AS customer_name FROM sales s
        JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id
        WHERE date(s.created_at) BETWEEN date(?) AND date(?) ORDER BY s.id DESC LIMIT 300`).all(from, to);
      return sendJson(res, 200, rows);
    }
    if (p.match(/^\/api\/sales\/\d+$/) && M === 'GET') {
      const user = requireUser(req, res); if (!user) return;
      const id = parseInt(p.split('/')[3], 10);
      const sale = db.prepare('SELECT s.*, u.name AS cashier, c.name AS customer_name FROM sales s JOIN users u ON u.id = s.user_id LEFT JOIN customers c ON c.id = s.customer_id WHERE s.id = ?').get(id);
      if (!sale) return sendJson(res, 404, { error: 'غير موجود' });
      const items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(id);
      if (user.role !== 'admin') for (const item of items) delete item.cost_cents;
      const returned = db.prepare('SELECT ri.sale_item_id, SUM(ri.qty) AS qty FROM return_items ri JOIN returns r ON r.id = ri.return_id WHERE r.sale_id = ? GROUP BY ri.sale_item_id').all(id);
      const retMap = Object.fromEntries(returned.map((r) => [r.sale_item_id, r.qty]));
      for (const it of items) it.returned_qty = retMap[it.id] || 0;
      return sendJson(res, 200, { sale, items });
    }
    if (p.match(/^\/api\/sales\/\d+\/void$/) && M === 'POST') {
      const admin = requireAdmin(req, res); if (!admin) return;
      const id = parseInt(p.split('/')[3], 10);
      const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
      if (!sale || sale.status === 'void') return sendJson(res, 400, { error: 'فاتورة غير قابلة للإلغاء' });
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const it of db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(id)) {
          db.prepare('UPDATE products SET stock_qty = stock_qty + ? WHERE id = ?').run(it.qty, it.product_id);
          db.prepare("INSERT INTO stock_movements (product_id, type, qty_delta, ref, user_id) VALUES (?, 'void', ?, ?, ?)").run(it.product_id, it.qty, sale.invoice_no, admin.id);
        }
        if (sale.customer_id && sale.pay_type !== 'cash') {
          const debtPart = sale.pay_type === 'credit' ? sale.total_cents : sale.total_cents - sale.paid_cents;
          if (debtPart > 0) {
            db.prepare('UPDATE customers SET balance_cents = balance_cents - ? WHERE id = ?').run(debtPart, sale.customer_id);
            db.prepare("INSERT INTO debts_ledger (customer_id, type, amount_cents, sale_id, user_id, note) VALUES (?, 'payment', ?, ?, ?, 'إلغاء فاتورة')").run(sale.customer_id, -debtPart, id, admin.id);
          }
        }
        db.prepare("UPDATE sales SET status = 'void' WHERE id = ?").run(id);
        db.exec('COMMIT');
        audit(admin.id, 'sale_void', sale.invoice_no);
        return sendJson(res, 200, { ok: true });
      } catch (e) { db.exec('ROLLBACK'); return sendJson(res, 400, { error: e.message }); }
    }
    if (p.match(/^\/api\/sales\/\d+\/return$/) && M === 'POST') {
      const user = requireUser(req, res); if (!user) return;
      const id = parseInt(p.split('/')[3], 10);
      const b = await parseBody(req);
      const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(id);
      if (!sale || sale.status === 'void') return sendJson(res, 400, { error: 'فاتورة غير صالحة للاسترجاع' });
      const method = b.method === 'credit_note' ? 'credit_note' : 'cash';
      db.exec('BEGIN IMMEDIATE');
      try {
        let total = 0;
        const retId = db.prepare('INSERT INTO returns (sale_id, user_id, total_cents, method) VALUES (?, ?, 0, ?)').run(id, user.id, method).lastInsertRowid;
        for (const line of b.items || []) {
          const it = db.prepare('SELECT * FROM sale_items WHERE id = ? AND sale_id = ?').get(parseInt(line.sale_item_id, 10), id);
          if (!it) throw new Error('بند غير موجود');
          const already = db.prepare('SELECT COALESCE(SUM(qty),0) AS q FROM return_items WHERE sale_item_id = ?').get(it.id).q;
          const qty = Number(line.qty) || 0;
          if (qty <= 0 || qty + already > it.qty) throw new Error('كمية استرجاع غير صالحة');
          const lineTotal = Math.round(it.price_cents * qty);
          total += lineTotal;
          db.prepare('INSERT INTO return_items (return_id, sale_item_id, product_id, qty, total_cents) VALUES (?, ?, ?, ?, ?)').run(retId, it.id, it.product_id, qty, lineTotal);
          db.prepare('UPDATE products SET stock_qty = stock_qty + ? WHERE id = ?').run(qty, it.product_id);
          db.prepare("INSERT INTO stock_movements (product_id, type, qty_delta, ref, user_id) VALUES (?, 'return', ?, ?, ?)").run(it.product_id, qty, sale.invoice_no, user.id);
        }
        if (!total) throw new Error('لا بنود للاسترجاع');
        db.prepare('UPDATE returns SET total_cents = ? WHERE id = ?').run(total, retId);
        const returnedSum = db.prepare('SELECT COALESCE(SUM(ri.total_cents),0) AS t FROM return_items ri JOIN returns r ON r.id = ri.return_id WHERE r.sale_id = ?').get(id).t;
        db.prepare('UPDATE sales SET status = ? WHERE id = ?').run(returnedSum >= sale.subtotal_cents ? 'returned' : 'partial_return', id);
        if (method === 'cash') {
          const session = ensureSession(user.id);
          db.prepare("INSERT INTO cash_movements (session_id, type, amount_cents, ref, user_id) VALUES (?, 'return_refund', ?, ?, ?)").run(session.id, -total, sale.invoice_no, user.id);
        } else if (sale.customer_id) {
          db.prepare('UPDATE customers SET balance_cents = balance_cents - ? WHERE id = ?').run(total, sale.customer_id);
          db.prepare("INSERT INTO debts_ledger (customer_id, type, amount_cents, sale_id, user_id, note) VALUES (?, 'payment', ?, ?, ?, 'استرجاع بضاعة')").run(sale.customer_id, -total, id, user.id);
        }
        db.exec('COMMIT');
        audit(user.id, 'sale_return', `${sale.invoice_no} — ${total}`);
        return sendJson(res, 200, { ok: true, total_cents: total });
      } catch (e) { db.exec('ROLLBACK'); return sendJson(res, 400, { error: e.message }); }
    }

    // ================= الزبائن والديون =================
    if (p === '/api/customers' && M === 'GET') {
      if (!requireUser(req, res)) return;
      const q = url.searchParams.get('q') || '';
      return sendJson(res, 200, db.prepare('SELECT * FROM customers WHERE name LIKE ? OR phone LIKE ? ORDER BY name LIMIT 300').all('%' + q + '%', '%' + q + '%'));
    }
    if (p === '/api/customers' && M === 'POST') {
      const user = requireUser(req, res); if (!user) return;
      const b = await parseBody(req);
      if (!b.name) return sendJson(res, 400, { error: 'الاسم مطلوب' });
      const id = db.prepare('INSERT INTO customers (name, phone, address, credit_limit_cents, notes) VALUES (?, ?, ?, ?, ?)')
        .run(b.name, b.phone || '', b.address || '', cents(b.credit_limit_cents), b.notes || '').lastInsertRowid;
      return sendJson(res, 200, { id });
    }
    if (p.match(/^\/api\/customers\/\d+$/) && M === 'PUT') {
      if (!requireUser(req, res)) return;
      const b = await parseBody(req);
      const id = parseInt(p.split('/')[3], 10);
      const old = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
      if (!old) return sendJson(res, 404, { error: 'غير موجود' });
      db.prepare('UPDATE customers SET name = ?, phone = ?, address = ?, credit_limit_cents = ?, notes = ? WHERE id = ?')
        .run(b.name ?? old.name, b.phone ?? old.phone, b.address ?? old.address, b.credit_limit_cents !== undefined ? cents(b.credit_limit_cents) : old.credit_limit_cents, b.notes ?? old.notes, id);
      return sendJson(res, 200, { ok: true });
    }
    if (p.match(/^\/api\/customers\/\d+\/ledger$/) && M === 'GET') {
      if (!requireUser(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT * FROM debts_ledger WHERE customer_id = ? ORDER BY id DESC LIMIT 200').all(parseInt(p.split('/')[3], 10)));
    }
    if (p.match(/^\/api\/customers\/\d+\/payment$/) && M === 'POST') {
      const user = requireUser(req, res); if (!user) return;
      const id = parseInt(p.split('/')[3], 10);
      const b = await parseBody(req);
      const amount = cents(b.amount_cents);
      if (!validCents(b.amount_cents) || amount <= 0) return sendJson(res, 400, { error: 'مبلغ غير صالح' });
      db.exec('BEGIN IMMEDIATE');
      try {
        const cust = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
        if (!cust) throw new Error('الزبون غير موجود');
        if (amount > cust.balance_cents) throw new Error('المبلغ يتجاوز رصيد الزبون المستحق');
        db.prepare('UPDATE customers SET balance_cents = balance_cents - ? WHERE id = ?').run(amount, id);
        db.prepare("INSERT INTO debts_ledger (customer_id, type, amount_cents, user_id, note) VALUES (?, 'payment', ?, ?, ?)").run(id, -amount, user.id, b.note || 'تسديد');
        const session = ensureSession(user.id);
        db.prepare("INSERT INTO cash_movements (session_id, type, amount_cents, ref, user_id) VALUES (?, 'debt_payment', ?, ?, ?)").run(session.id, amount, 'زبون ' + id, user.id);
        db.exec('COMMIT');
        audit(user.id, 'debt_payment', `زبون ${id}: ${amount}`);
        return sendJson(res, 200, { ok: true });
      } catch (e) { db.exec('ROLLBACK'); return sendJson(res, 400, { error: e.message }); }
    }

    // ================= الموردون والمشتريات =================
    if (p === '/api/suppliers' && M === 'GET') {
      if (!requireUser(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT * FROM suppliers ORDER BY name').all());
    }
    if (p === '/api/suppliers' && M === 'POST') {
      if (!requireUser(req, res)) return;
      const b = await parseBody(req);
      if (!b.name) return sendJson(res, 400, { error: 'الاسم مطلوب' });
      const id = db.prepare('INSERT INTO suppliers (name, phone, address, notes) VALUES (?, ?, ?, ?)').run(b.name, b.phone || '', b.address || '', b.notes || '').lastInsertRowid;
      return sendJson(res, 200, { id });
    }
    if (p.match(/^\/api\/suppliers\/\d+\/payment$/) && M === 'POST') {
      const user = requireAdmin(req, res); if (!user) return;
      const id = parseInt(p.split('/')[3], 10);
      const b = await parseBody(req);
      const amount = cents(b.amount_cents);
      if (!validCents(b.amount_cents) || amount <= 0) return sendJson(res, 400, { error: 'مبلغ غير صالح' });
      db.exec('BEGIN IMMEDIATE');
      try {
        const supplier = db.prepare('SELECT * FROM suppliers WHERE id = ?').get(id);
        if (!supplier) throw new Error('المورد غير موجود');
        if (amount > supplier.balance_cents) throw new Error('المبلغ يتجاوز رصيد المورد المستحق');
        db.prepare('UPDATE suppliers SET balance_cents = balance_cents - ? WHERE id = ?').run(amount, id);
        const session = ensureSession(user.id);
        db.prepare("INSERT INTO cash_movements (session_id, type, amount_cents, ref, user_id) VALUES (?, 'supplier_payment', ?, ?, ?)").run(session.id, -amount, 'مورد ' + id, user.id);
        db.exec('COMMIT');
        return sendJson(res, 200, { ok: true });
      } catch (e) { db.exec('ROLLBACK'); return sendJson(res, 400, { error: e.message }); }
    }
    if (p === '/api/purchases' && M === 'GET') {
      if (!requireUser(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT pu.*, s.name AS supplier_name FROM purchases pu LEFT JOIN suppliers s ON s.id = pu.supplier_id ORDER BY pu.id DESC LIMIT 200').all());
    }
    if (p === '/api/purchases' && M === 'POST') {
      const user = requireAdmin(req, res); if (!user) return;
      const b = await parseBody(req);
      if (!Array.isArray(b.items) || !b.items.length) return sendJson(res, 400, { error: 'لا بنود' });
      db.exec('BEGIN IMMEDIATE');
      try {
        let total = 0;
        const items = b.items.map((it) => {
          const productId = Number(it.product_id);
          const qty = finiteNumber(it.qty);
          const cost = finiteNumber(it.cost_cents);
          if (!Number.isSafeInteger(productId) || productId <= 0 || !validQty(it.qty) || !validCents(it.cost_cents))
            throw new Error('بيانات بند الشراء غير صالحة');
          const product = db.prepare('SELECT id FROM products WHERE id = ?').get(productId);
          if (!product) throw new Error(`المنتج غير موجود: ${productId}`);
          const lineTotal = Math.round(cents(cost) * qty);
          if (!Number.isSafeInteger(lineTotal)) throw new Error('قيمة بند الشراء كبيرة جداً');
          total += lineTotal;
          if (!Number.isSafeInteger(total)) throw new Error('إجمالي الشراء كبير جداً');
          return { productId, qty, cost: cents(cost) };
        });
        const supplierId = b.supplier_id ? Number(b.supplier_id) : null;
        if (supplierId !== null && (!Number.isSafeInteger(supplierId) || supplierId <= 0 || !db.prepare('SELECT id FROM suppliers WHERE id = ?').get(supplierId)))
          throw new Error('المورد غير موجود');
        if (!validCents(b.paid_cents ?? 0)) throw new Error('المبلغ المدفوع غير صالح');
        const paid = cents(b.paid_cents ?? 0);
        if (paid > total) throw new Error('المبلغ المدفوع يتجاوز إجمالي الشراء');
        const pid = db.prepare('INSERT INTO purchases (ref, supplier_id, user_id, total_cents, paid_cents) VALUES (?, ?, ?, ?, ?)')
          .run(b.ref || '', supplierId, user.id, total, paid).lastInsertRowid;
        for (const it of items) {
          db.prepare('INSERT INTO purchase_items (purchase_id, product_id, qty, cost_cents) VALUES (?, ?, ?, ?)').run(pid, it.productId, it.qty, it.cost);
          db.prepare('UPDATE products SET stock_qty = stock_qty + ?, cost_cents = ? WHERE id = ?').run(it.qty, it.cost, it.productId);
          db.prepare("INSERT INTO stock_movements (product_id, type, qty_delta, ref, user_id) VALUES (?, 'purchase', ?, ?, ?)").run(it.productId, it.qty, b.ref || ('شراء ' + pid), user.id);
        }
        if (supplierId && total - paid > 0) db.prepare('UPDATE suppliers SET balance_cents = balance_cents + ? WHERE id = ?').run(total - paid, supplierId);
        if (paid > 0) {
          const session = ensureSession(user.id);
          db.prepare("INSERT INTO cash_movements (session_id, type, amount_cents, ref, user_id) VALUES (?, 'supplier_payment', ?, ?, ?)").run(session.id, -paid, b.ref || ('شراء ' + pid), user.id);
        }
        db.exec('COMMIT');
        audit(user.id, 'purchase', `${pid} — ${total}`);
        return sendJson(res, 200, { id: pid, total_cents: total });
      } catch (e) { db.exec('ROLLBACK'); return sendJson(res, 400, { error: e.message }); }
    }

    // ================= جلسات الصندوق والإغلاق Z =================
    if (p === '/api/session/current' && M === 'GET') {
      const user = requireUser(req, res); if (!user) return;
      const s = currentSession(user.id);
      if (!s) return sendJson(res, 200, null);
      const moves = db.prepare('SELECT * FROM cash_movements WHERE session_id = ? ORDER BY id DESC').all(s.id);
      const expected = s.opening_cents + moves.reduce((a, m) => a + m.amount_cents, 0);
      return sendJson(res, 200, { session: s, movements: moves, expected_cents: expected });
    }
    if (p === '/api/session/open' && M === 'POST') {
      const user = requireUser(req, res); if (!user) return;
      if (currentSession(user.id)) return sendJson(res, 409, { error: 'توجد جلسة مفتوحة مسبقاً' });
      const b = await parseBody(req);
      const id = db.prepare('INSERT INTO cash_sessions (user_id, opening_cents) VALUES (?, ?)').run(user.id, cents(b.opening_cents)).lastInsertRowid;
      return sendJson(res, 200, { id });
    }
    if (p === '/api/session/expense' && M === 'POST') {
      const user = requireUser(req, res); if (!user) return;
      const b = await parseBody(req);
      const amount = cents(b.amount_cents);
      if (amount <= 0) return sendJson(res, 400, { error: 'مبلغ غير صالح' });
      const s = ensureSession(user.id);
      db.prepare("INSERT INTO cash_movements (session_id, type, amount_cents, note, user_id) VALUES (?, 'expense', ?, ?, ?)").run(s.id, -amount, b.note || 'مصروف', user.id);
      return sendJson(res, 200, { ok: true });
    }
    if (p === '/api/session/close' && M === 'POST') {
      const user = requireUser(req, res); if (!user) return;
      const s = currentSession(user.id);
      if (!s) return sendJson(res, 404, { error: 'لا جلسة مفتوحة' });
      const b = await parseBody(req);
      const moves = db.prepare('SELECT * FROM cash_movements WHERE session_id = ?').all(s.id);
      const expected = s.opening_cents + moves.reduce((a, m) => a + m.amount_cents, 0);
      const counted = cents(b.counted_cents);
      const byType = {};
      for (const m of moves) byType[m.type] = (byType[m.type] || 0) + m.amount_cents;
      const salesAgg = db.prepare(`SELECT COALESCE(SUM(total_cents),0) AS t, COUNT(*) AS n,
        COALESCE(SUM(CASE WHEN pay_type = 'credit' THEN total_cents WHEN pay_type = 'mixed' THEN total_cents - paid_cents ELSE 0 END),0) AS credit_t
        FROM sales WHERE session_id = ? AND status != 'void'`).get(s.id);
      db.prepare("UPDATE cash_sessions SET closed_at = datetime('now'), closing_counted_cents = ?, expected_cents = ?, diff_cents = ?, status = 'closed' WHERE id = ?")
        .run(counted, expected, counted - expected, s.id);
      audit(user.id, 'session_close', `جلسة ${s.id}: متوقع ${expected} / معدود ${counted} / فرق ${counted - expected}`);
      return sendJson(res, 200, { report: { session_id: s.id, opened_at: s.opened_at, opening_cents: s.opening_cents, expected_cents: expected, counted_cents: counted, diff_cents: counted - expected, by_type: byType, sales_count: salesAgg.n, sales_total_cents: salesAgg.t, credit_total_cents: salesAgg.credit_t } });
    }
    if (p === '/api/session/history' && M === 'GET') {
      const admin = requireAdmin(req, res); if (!admin) return;
      return sendJson(res, 200, db.prepare('SELECT cs.*, u.name AS cashier FROM cash_sessions cs JOIN users u ON u.id = cs.user_id ORDER BY cs.id DESC LIMIT 100').all());
    }

    // ================= التحليلات (مدير) =================
    if (p === '/api/analytics' && M === 'GET') {
      const admin = requireAdmin(req, res); if (!admin) return;
      const today = db.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(total_cents),0) AS total,
        COALESCE(SUM((SELECT SUM((si.price_cents - si.cost_cents) * si.qty) FROM sale_items si WHERE si.sale_id = s.id)),0) AS profit
        FROM sales s WHERE date(s.created_at) = date('now') AND s.status != 'void'`).get();
      const month = db.prepare(`SELECT COALESCE(SUM(total_cents),0) AS total,
        COALESCE(SUM((SELECT SUM((si.price_cents - si.cost_cents) * si.qty) FROM sale_items si WHERE si.sale_id = s.id)),0) AS profit
        FROM sales s WHERE strftime('%Y-%m', s.created_at) = strftime('%Y-%m', 'now') AND s.status != 'void'`).get();
      const days = db.prepare(`SELECT date(created_at) AS d, COALESCE(SUM(total_cents),0) AS total, COUNT(*) AS n
        FROM sales WHERE created_at >= datetime('now', '-13 days') AND status != 'void' GROUP BY d ORDER BY d`).all();
      const top = db.prepare(`SELECT si.name_snapshot AS name, SUM(si.qty) AS qty, SUM(si.total_cents) AS total
        FROM sale_items si JOIN sales s ON s.id = si.sale_id WHERE s.status != 'void' GROUP BY si.product_id ORDER BY total DESC LIMIT 8`).all();
      const lowStock = db.prepare('SELECT * FROM products WHERE active = 1 AND stock_qty <= min_stock ORDER BY stock_qty LIMIT 20').all();
      const debts = db.prepare('SELECT COALESCE(SUM(balance_cents),0) AS t FROM customers').get().t;
      const stockValue = db.prepare('SELECT COALESCE(SUM(cost_cents * stock_qty),0) AS t FROM products WHERE active = 1').get().t;
      return sendJson(res, 200, { today, month, days, top, low_stock: lowStock, debts_cents: debts, stock_value_cents: stockValue });
    }

    // ================= الإعدادات =================
    if (p === '/api/settings' && M === 'GET') {
      if (!requireUser(req, res)) return;
      const s = allSettings();
      delete s.licence_json;
      return sendJson(res, 200, s);
    }
    if (p === '/api/settings' && M === 'PUT') {
      const admin = requireAdmin(req, res); if (!admin) return;
      const b = await parseBody(req);
      const allowed = ['store_name', 'store_address', 'store_phone', 'store_rc', 'store_nif', 'receipt_footer', 'printer_mode', 'printer_host', 'printer_port', 'printer_share'];
      for (const k of allowed) if (b[k] !== undefined) setSetting(k, b[k]);
      audit(admin.id, 'settings_update', Object.keys(b).join(','));
      return sendJson(res, 200, { ok: true });
    }

    // ================= الطباعة الحقيقية =================
    if (p === '/api/print/receipt' && M === 'POST') {
      const user = requireUser(req, res); if (!user) return;
      const b = await parseBody(req);
      const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(parseInt(b.sale_id, 10));
      if (!sale) return sendJson(res, 404, { error: 'فاتورة غير موجودة' });
      const items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(sale.id);
      const cashier = db.prepare('SELECT name FROM users WHERE id = ?').get(sale.user_id);
      const cust = sale.customer_id ? db.prepare('SELECT name FROM customers WHERE id = ?').get(sale.customer_id) : null;
      const buf = escpos.buildReceipt({ store: allSettings(), sale, items, cashierName: cashier ? cashier.name : '', customerName: cust ? cust.name : '' });
      const r = await sendPrint(buf);
      return sendJson(res, 200, { ok: true, channel: r });
    }
    if (p === '/api/print/drawer' && M === 'POST') {
      if (!requireUser(req, res)) return;
      const r = await sendPrint(escpos.drawerKick());
      return sendJson(res, 200, { ok: true, channel: r });
    }
    if (p === '/api/print/test' && M === 'POST') {
      if (!requireAdmin(req, res)) return;
      const r = await sendPrint(escpos.buildTestPage(allSettings()));
      return sendJson(res, 200, { ok: true, channel: r });
    }

    // ================= النسخ الاحتياطي =================
    if (p === '/api/backups' && M === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, backup.listBackups());
    }
    if (p === '/api/backups' && M === 'POST') {
      const admin = requireAdmin(req, res); if (!admin) return;
      const file = backup.createBackup();
      audit(admin.id, 'backup', path.basename(file));
      return sendJson(res, 200, { ok: true, file: path.basename(file) });
    }

    // ================= الترخيص والتدقيق =================
    if (p === '/api/licence' && M === 'GET') {
      if (!requireUser(req, res)) return;
      return sendJson(res, 200, licence.licenceStatus());
    }
    if (p === '/api/licence/import' && M === 'POST') {
      const admin = requireAdmin(req, res); if (!admin) return;
      const b = await parseBody(req);
      try {
        const st = licence.importLicence(b.licence_json || '');
        audit(admin.id, 'licence_import', st.state);
        return sendJson(res, 200, st);
      } catch (e) { return sendJson(res, 400, { error: e.message }); }
    }
    if (p === '/api/licence/online-activate' && M === 'POST') {
      const admin = requireAdmin(req, res); if (!admin) return;
      const b = await parseBody(req);
      try {
        const st = await licence.onlineActivate(b.license_key, b.server_url);
        audit(admin.id, 'licence_online_activate', st.state);
        return sendJson(res, 200, { ok: true, status: st });
      } catch (e) { return sendJson(res, 400, { error: e.message }); }
    }
    if (p === '/api/licence/register' && M === 'POST') {
      const admin = requireAdmin(req, res); if (!admin) return;
      const b = await parseBody(req);
      try {
        const regRes = await licence.registerClient(b.server_url);
        audit(admin.id, 'licence_client_register', 'تم تسجيل الجهاز في لوحة التحكم');
        return sendJson(res, 200, { ok: true, data: regRes });
      } catch (e) { return sendJson(res, 400, { error: e.message }); }
    }
    if (p === '/api/licence/online-sync' && M === 'POST') {
      const admin = requireAdmin(req, res); if (!admin) return;
      const b = await parseBody(req);
      try {
        const resData = await licence.onlineHandshake(b.server_url);
        return sendJson(res, 200, { ok: true, data: resData });
      } catch (e) { return sendJson(res, 400, { error: e.message }); }
    }
    if (p === '/api/audit' && M === 'GET') {
      if (!requireAdmin(req, res)) return;
      return sendJson(res, 200, db.prepare('SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT 150').all());
    }

    if (p.startsWith('/api/')) return sendJson(res, 404, { error: 'مسار غير موجود' });

    // ================= الملفات الثابتة =================
    let filePath = p === '/' ? '/index.html' : p;
    filePath = path.normalize(path.join(PUBLIC, filePath));
    if (!filePath.startsWith(PUBLIC) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory())
      return sendJson(res, 404, { error: 'غير موجود' });
    const ext = path.extname(filePath);
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(filePath).pipe(res);
  } catch (e) {
    if (!res.headersSent) {
      const badJson = e.message === 'JSON غير صالح';
      if (!badJson) console.error('[SmartStorePro] Request failed:', e);
      sendJson(res, badJson ? 400 : 500, { error: badJson ? 'JSON غير صالح' : 'حدث خطأ داخلي' });
    }
  }
});

const ifaces = [];
const nets = require('node:os').networkInterfaces();
for (const list of Object.values(nets)) for (const n of list || []) if (n.family === 'IPv4' && !n.internal) ifaces.push(n.address);

server.listen(PORT, '0.0.0.0', () => {
  backup.startAutoBackup();
  console.log('==========================================================');
  console.log('  SMART STORE PRO v2 — EL GOLEA DEV');
  console.log(`  محلي:      http://localhost:${PORT}`);
  for (const ip of ifaces) console.log(`  شبكة المحل: http://${ip}:${PORT}`);
  console.log('==========================================================');
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.log(`المنفذ ${PORT} مشغول — توجد نسخة خادم تعمل مسبقاً.`); process.exit(0); }
  throw e;
});
