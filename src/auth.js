'use strict';
/* SMART STORE PRO v2 — التوثيق والجلسات والأدوار (scrypt + رموز جلسة مُجزّأة) */
const crypto = require('node:crypto');
const { db } = require('./db');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { hash, salt };
}
function verifyPassword(password, salt, expected) {
  const { hash } = hashPassword(password, salt);
  const a = Buffer.from(hash, 'hex'), b = Buffer.from(expected, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function createUser(name, username, password, role) {
  const { hash, salt } = hashPassword(password);
  return db.prepare('INSERT INTO users (name, username, pass_hash, salt, role) VALUES (?, ?, ?, ?, ?)')
    .run(name, username.toLowerCase().trim(), hash, salt, role).lastInsertRowid;
}
function createSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const expires = new Date(Date.now() + 12 * 3600 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(tokenHash, userId, expires);
  return token;
}
function userFromToken(token) {
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const row = db.prepare(`SELECT u.id, u.name, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > datetime('now') AND u.active = 1`).get(tokenHash);
  return row || null;
}
function destroySession(token) {
  if (!token) return;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}
function tokenFromReq(req) {
  const auth = req.headers['authorization'] || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  const cookie = req.headers['cookie'] || '';
  const m = cookie.match(/(?:^|;\s*)ssp_session=([a-f0-9]+)/);
  return m ? m[1] : null;
}
module.exports = { hashPassword, verifyPassword, createUser, createSession, userFromToken, destroySession, tokenFromReq };
