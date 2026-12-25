'use strict';
/*
 * SMART STORE PRO v2 — طبقة قاعدة البيانات (SQLite مدمجة، WAL)
 * كل المبالغ المالية تُخزَّن بالسنتيم (عدد صحيح) — لا تقريب أبداً.
 */
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const DATA_DIR = process.env.SMARTSTORE_DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });
const DB_PATH = path.join(DATA_DIR, 'smart_store.db');

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  username TEXT UNIQUE NOT NULL,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'cashier' CHECK (role IN ('admin','cashier')),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, icon TEXT DEFAULT 'category', color TEXT DEFAULT '#0E7C7B', sort INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  barcode TEXT UNIQUE,
  name TEXT NOT NULL,
  category_id INTEGER REFERENCES categories(id),
  cost_cents INTEGER NOT NULL DEFAULT 0,
  price_cents INTEGER NOT NULL DEFAULT 0,
  stock_qty REAL NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'قطعة',
  min_stock REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, phone TEXT, address TEXT,
  credit_limit_cents INTEGER NOT NULL DEFAULT 0,
  balance_cents INTEGER NOT NULL DEFAULT 0,
  notes TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, phone TEXT, address TEXT,
  balance_cents INTEGER NOT NULL DEFAULT 0,
  notes TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS cash_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  opened_at TEXT NOT NULL DEFAULT (datetime('now')),
  opening_cents INTEGER NOT NULL DEFAULT 0,
  closed_at TEXT, closing_counted_cents INTEGER,
  expected_cents INTEGER, diff_cents INTEGER,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed'))
);
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_no TEXT UNIQUE NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  session_id INTEGER REFERENCES cash_sessions(id),
  customer_id INTEGER REFERENCES customers(id),
  pay_type TEXT NOT NULL DEFAULT 'cash' CHECK (pay_type IN ('cash','credit','mixed')),
  subtotal_cents INTEGER NOT NULL DEFAULT 0,
  discount_cents INTEGER NOT NULL DEFAULT 0,
  total_cents INTEGER NOT NULL DEFAULT 0,
  paid_cents INTEGER NOT NULL DEFAULT 0,
  change_cents INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done','partial_return','returned','void')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  product_id INTEGER REFERENCES products(id),
  name_snapshot TEXT NOT NULL,
  price_cents INTEGER NOT NULL, cost_cents INTEGER NOT NULL DEFAULT 0,
  qty REAL NOT NULL, total_cents INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS returns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  total_cents INTEGER NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','credit_note')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS return_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  return_id INTEGER NOT NULL REFERENCES returns(id),
  sale_item_id INTEGER NOT NULL REFERENCES sale_items(id),
  product_id INTEGER REFERENCES products(id),
  qty REAL NOT NULL, total_cents INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ref TEXT, supplier_id INTEGER REFERENCES suppliers(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  total_cents INTEGER NOT NULL DEFAULT 0,
  paid_cents INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS purchase_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id INTEGER NOT NULL REFERENCES purchases(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty REAL NOT NULL, cost_cents INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id),
  type TEXT NOT NULL CHECK (type IN ('sale','return','purchase','adjust','void')),
  qty_delta REAL NOT NULL, ref TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS debts_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  type TEXT NOT NULL CHECK (type IN ('debt','payment')),
  amount_cents INTEGER NOT NULL,
  sale_id INTEGER REFERENCES sales(id),
  user_id INTEGER REFERENCES users(id),
  note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS cash_movements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id INTEGER REFERENCES cash_sessions(id),
  type TEXT NOT NULL CHECK (type IN ('sale','return_refund','debt_payment','supplier_payment','expense','in','out')),
  amount_cents INTEGER NOT NULL, ref TEXT, note TEXT,
  user_id INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id),
  action TEXT NOT NULL, details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
CREATE INDEX IF NOT EXISTS idx_sales_created ON sales(created_at);
CREATE INDEX IF NOT EXISTS idx_items_sale ON sale_items(sale_id);
CREATE INDEX IF NOT EXISTS idx_movements_product ON stock_movements(product_id);
`);

// ---------- إعدادات ----------
function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}
function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value == null ? null : String(value));
}
function allSettings() {
  const out = {};
  for (const r of db.prepare('SELECT key, value FROM settings').all()) out[r.key] = r.value;
  return out;
}

// ---------- تدقيق ----------
function audit(userId, action, details = '') {
  try { db.prepare('INSERT INTO audit_log (user_id, action, details) VALUES (?, ?, ?)').run(userId || null, action, String(details).slice(0, 500)); } catch (_) {}
}

// ---------- رقم فاتورة تسلسلي ----------
function nextInvoiceNo() {
  const year = new Date().getFullYear();
  const key = 'invoice_seq_' + year;
  const n = parseInt(getSetting(key, '0'), 10) + 1;
  setSetting(key, String(n));
  return `INV-${year}-${String(n).padStart(6, '0')}`;
}

// ---------- بيانات تجريبية اختيارية (لا تُزرع إلا بطلب صريح من معالج الإعداد) ----------
function seedDemo() {
  const cats = [
    ['مواد غذائية', 'shopping_basket', '#059669'], ['مشروبات', 'local_drink', '#2563EB'],
    ['ألبان وأجبان', 'egg', '#D97706'], ['خبز ومعجنات', 'bakery_dining', '#B45309'],
    ['تنظيف', 'cleaning_services', '#7C3AED'], ['عناية شخصية', 'spa', '#DB2777'],
  ];
  const catIds = cats.map(([name, icon, color]) =>
    db.prepare('INSERT INTO categories (name, icon, color) VALUES (?, ?, ?)').run(name, icon, color).lastInsertRowid);
  const prods = [
    ['6194001501011', 'زيت عافية 5L', 0, 115000, 132000, 24, 'قطعة', 5],
    ['6194001501028', 'سكر أبيض 1kg', 0, 8200, 10000, 120, 'قطعة', 20],
    ['6194001501035', 'سميد رفيع 25kg', 0, 310000, 350000, 15, 'قطعة', 3],
    ['6194001501042', 'قهوة فاكتو 250g', 0, 28000, 34000, 40, 'قطعة', 8],
    ['6194001501059', 'ماء مصدر 1.5L ×6', 1, 18000, 22000, 60, 'رزمة', 10],
    ['6194001501066', 'كوكاكولا 1L', 1, 8500, 10000, 72, 'قطعة', 12],
    ['6194001501073', 'حليب كانديا 1L', 2, 11500, 13000, 48, 'قطعة', 10],
    ['6194001501080', 'جبن البقرة الضاحكة ×16', 2, 19000, 23000, 30, 'قطعة', 6],
    ['6194001501097', 'باغيت', 3, 800, 1000, 100, 'قطعة', 20],
    ['6194001501103', 'صابون سائل أواني 750ml', 4, 15000, 18500, 36, 'قطعة', 6],
    ['6194001501110', 'جافيل 1L', 4, 6000, 7500, 50, 'قطعة', 10],
    ['6194001501127', 'معجون أسنان سيجنال 75ml', 5, 14000, 17000, 25, 'قطعة', 5],
  ];
  const ins = db.prepare('INSERT INTO products (barcode, name, category_id, cost_cents, price_cents, stock_qty, unit, min_stock) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  for (const [bc, name, ci, cost, price, stock, unit, min] of prods) ins.run(bc, name, catIds[ci], cost, price, stock, unit, min);
  db.prepare('INSERT INTO customers (name, phone, credit_limit_cents) VALUES (?, ?, ?)').run('محمد بن يوسف', '0550123456', 500000);
  db.prepare('INSERT INTO suppliers (name, phone) VALUES (?, ?)').run('شركة التوزيع الجنوب', '0660987654');
}

module.exports = { db, DB_PATH, DATA_DIR, getSetting, setSetting, allSettings, audit, nextInvoiceNo, seedDemo };
