'use strict';
/* SMART STORE PRO v2 — النسخ الاحتياطي: تلقائي يومي + يدوي، مع تدوير (آخر 14 نسخة) */
const fs = require('node:fs');
const path = require('node:path');
const { db, DB_PATH, DATA_DIR } = require('./db');

const BACKUP_DIR = path.join(DATA_DIR, 'backups');

function createBackup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(BACKUP_DIR, `smart_store-${stamp}.db`);
  fs.copyFileSync(DB_PATH, dest);
  rotate();
  return dest;
}
function rotate(keep = 14) {
  if (!fs.existsSync(BACKUP_DIR)) return;
  const files = fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).sort().reverse();
  for (const f of files.slice(keep)) { try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch (_) {} }
}
function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) return [];
  return fs.readdirSync(BACKUP_DIR).filter((f) => f.endsWith('.db')).sort().reverse()
    .map((f) => { const st = fs.statSync(path.join(BACKUP_DIR, f)); return { name: f, size: st.size, mtime: st.mtime.toISOString() }; });
}
function startAutoBackup() {
  const DAY = 24 * 3600 * 1000;
  const last = listBackups()[0];
  if (!last || Date.now() - new Date(last.mtime).getTime() > DAY) { try { createBackup(); } catch (_) {} }
  setInterval(() => { try { createBackup(); } catch (_) {} }, DAY).unref();
}
module.exports = { createBackup, listBackups, startAutoBackup, BACKUP_DIR };
