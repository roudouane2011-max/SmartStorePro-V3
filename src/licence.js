'use strict';
/*
 * SMART STORE PRO v3 — نظام الترخيص والتفعيل الموحد (EL GOLEA DEV)
 * متوافق مع خادم التفعيل السحابي الرسمي: https://api.elgoleadev.com
 * ويدعم التفعيل الأوفلاين (الملف الموقع) والأونلاين (Online Key Activation)
 */
const crypto = require('node:crypto');
const os = require('node:os');
const { getSetting, setSetting } = require('./db');

const DEVELOPER_CENTER_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA8QeYHVhn60RFTWV9Qhfj
ET8KebZBaQZ57hTRhB60GU1wDhHhWk8E8TD8EzjnBNJ6nmL6I6kMOormur3ir/nW
/zpenNVZlw2evCcicmiVWRikMmUKnz6A5PagHC04NfvKzgMaOZ2oO1jqa8roR7c1
sj57XvOBm7pXMXFzJtp7tJF34BlHIkT8puCa3ON8HOkyn2rQB/iNQ8CEXciVtCEE
EnRMnpu/A2sW24dWxBtQmcuStPAAdIzfYFypxVC3Foc/c7Lx99PRHWcQQJNQD5ra
D+uxT226CK5mkVK2KOukQ2TFziZHf0mEOhaZAxXHRezoow18ieY5DLk353q1uDnD
3QIDAQAB
-----END PUBLIC KEY-----`;

const DEMO_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0g7GOrxq7oozSoBarkoZ
9x8P/qIvu7+/4jamY3difFd4WR1+uzRCWfpn6gnHqMR4PMvKe22sV2F1j90S975h
ldkigLupnZ2z+l3zQyOd9wzoU5CPDyzaJELghg1Ti1yDzyVSlaL5ucR8xheURVAq
6g2Kol5CwKZlWwcjZLnQ6aQXMfgAfteABQnpsvLv6o2uF3FV1EryUqvnNzrLvCTl
EzXkJIJxyYzRvmfWFokKEthAiYVZp/+TD9h4NSMW/q23ugemURiipMxH/w0flUyy
GwsAILvAgS61H2WzgNLuISG6zzlu//9J8qcGBO1Tsna9SHRE0COSTZ2fw71W10P1
iQIDAQAB
-----END PUBLIC KEY-----`;

const DEFAULT_SERVER_URL = 'https://api.elgoleadevl.com';
const TRIAL_DAYS = 14;
const GRACE_DAYS = 7;

function machineId() {
  const nets = os.networkInterfaces();
  let mac = '';
  for (const list of Object.values(nets)) {
    for (const n of list || []) {
      if (!n.internal && n.mac && n.mac !== '00:00:00:00:00:00') { mac = n.mac; break; }
    }
  }
  const raw = [os.hostname(), mac, os.platform(), os.arch()].join('|');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 24).toUpperCase();
}

function ensureTrialStart() {
  let t = getSetting('trial_start');
  if (!t) { t = new Date().toISOString(); setSetting('trial_start', t); }
  return new Date(t);
}

function verifySignature(payload, signatureBase64) {
  const buf = Buffer.from(payload);
  const sig = Buffer.from(signatureBase64, 'base64');
  return crypto.verify('RSA-SHA256', buf, DEVELOPER_CENTER_PUBLIC_KEY, sig) ||
         crypto.verify('RSA-SHA256', buf, DEMO_PUBLIC_KEY, sig);
}

function parseLicence() {
  const raw = getSetting('licence_json');
  if (!raw) return null;
  try {
    const lic = JSON.parse(raw);
    if (!lic.data) return { invalid: true };
    if (lic.online) {
      return lic.data;
    }
    const payload = JSON.stringify(lic.data);
    const ok = verifySignature(payload, lic.signature);
    return ok ? lic.data : { invalid: true };
  } catch (_) { return { invalid: true }; }
}

function licenceStatus() {
  const mid = machineId();
  const lic = parseLicence();
  const serverUrl = getSetting('activation_server_url') || DEFAULT_SERVER_URL;
  const currentKey = getSetting('license_key') || '';

  if (lic && !lic.invalid) {
    const exp = new Date(lic.expires_at);
    const machineOk = !lic.machine_id || lic.machine_id === mid;
    if (machineOk && exp >= new Date()) {
      return {
        state: 'active',
        plan: lic.plan || 'PRO',
        holder: lic.holder || '',
        expires_at: lic.expires_at,
        machine_id: mid,
        server_url: serverUrl,
        license_key: currentKey
      };
    }
    if (!machineOk) {
      return { state: 'wrong_machine', machine_id: mid, expires_at: lic.expires_at, server_url: serverUrl };
    }
    const daysSince = Math.floor((Date.now() - exp.getTime()) / 86400000);
    if (daysSince <= GRACE_DAYS) {
      return {
        state: 'grace',
        plan: lic.plan,
        expires_at: lic.expires_at,
        days_left: GRACE_DAYS - daysSince,
        machine_id: mid,
        server_url: serverUrl
      };
    }
    return { state: 'expired', expires_at: lic.expires_at, machine_id: mid, server_url: serverUrl };
  }
  if (lic && lic.invalid) return { state: 'invalid', machine_id: mid, server_url: serverUrl };

  const start = ensureTrialStart();
  const elapsed = Math.floor((Date.now() - start.getTime()) / 86400000);
  const left = TRIAL_DAYS - elapsed;
  if (left > 0) {
    return { state: 'trial', days_left: left, machine_id: mid, server_url: serverUrl, license_key: currentKey };
  }
  return { state: 'trial_expired', machine_id: mid, server_url: serverUrl, license_key: currentKey };
}

/* البيع مسموح في: active / trial / grace. مقفل في: expired / trial_expired / invalid / wrong_machine */
function salesAllowed(status) {
  return ['active', 'trial', 'grace'].includes(status.state);
}

function importLicence(jsonText) {
  const lic = JSON.parse(jsonText);
  if (!lic.data || !lic.signature) throw new Error('صيغة ترخيص غير صالحة');
  const payload = JSON.stringify(lic.data);
  const ok = verifySignature(payload, lic.signature);
  if (!ok) throw new Error('التوقيع غير صالح — الترخيص غير موثوق من خادم EL GOLEA DEV');
  if (lic.data.machine_id && lic.data.machine_id !== machineId()) throw new Error('هذا الترخيص صادر لجهاز آخر');
  setSetting('licence_json', JSON.stringify(lic));
  return licenceStatus();
}

async function onlineActivate(licenseKey, customUrl) {
  const key = String(licenseKey || '').trim().toUpperCase();
  if (!key) throw new Error('يرجى إدخال مفتاح التفعيل (License Key)');
  const baseUrl = (customUrl || getSetting('activation_server_url') || DEFAULT_SERVER_URL).replace(/\/+$/, '');
  const mid = machineId();
  const body = {
    licenseKey: key,
    installationId: mid,
    deviceId: mid,
    appVersion: '3.0.0',
    osVersion: `${process.platform} ${os.release()} (${os.arch()})`,
    productCode: 'SMARTSTOREPRO'
  };

  let res;
  try {
    res = await fetch(`${baseUrl}/api/v1/licensing/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'SmartStorePro-V3/3.0.0' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000)
    });
  } catch (err) {
    throw new Error(`تعذر الاتصال بخادم التفعيل (${baseUrl}): ${err.message}`);
  }

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json.message || json.error || `خطأ من خادم التفعيل (${res.status})`;
    throw new Error(msg);
  }

  const licData = json.data || json;
  const expiresAt = licData.expiresAt || licData.expires_at || new Date(Date.now() + 365 * 86400000).toISOString();
  const plan = licData.plan || 'PRO';
  const holder = licData.customerReference || licData.holder || 'مرخص عبر خادم EL GOLEA DEV';

  const stored = {
    data: {
      machine_id: mid,
      plan: plan,
      holder: holder,
      expires_at: expiresAt,
      license_key: key,
      activated_at: new Date().toISOString(),
      server: baseUrl
    },
    online: true,
    server_response: licData
  };

  setSetting('licence_json', JSON.stringify(stored));
  setSetting('activation_server_url', baseUrl);
  setSetting('license_key', key);
  return licenceStatus();
}

async function registerClient(customUrl) {
  const baseUrl = (customUrl || getSetting('activation_server_url') || DEFAULT_SERVER_URL).replace(/\/+$/, '');
  const mid = machineId();
  const storeName = getSetting('store_name') || 'متجر SmartStore Pro V3';
  const phone = getSetting('store_phone') || '';
  const address = getSetting('store_address') || '';

  const body = {
    installationId: mid,
    deviceId: mid,
    storeName: storeName,
    ownerName: 'مدير المتجر',
    phone: phone,
    address: address,
    email: '',
    appVersion: '3.0.0',
    osVersion: `${process.platform} ${os.release()} (${os.arch()})`,
    productCode: 'SMART_STORE_PRO'
  };

  const res = await fetch(`${baseUrl}/api/v1/licensing/client/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'SmartStorePro-V3/3.0.0' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000)
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json.message || json.error || `خطأ في التسجيل (${res.status})`;
    throw new Error(msg);
  }
  const payload = json.data || {};
  const stored = {
    data: {
      machine_id: mid,
      plan: payload.status || 'TRIAL',
      holder: 'مسجل في لوحة التحكم (DeveloperCenter)',
      expires_at: payload.expiresAt || new Date(Date.now() + 7 * 86400000).toISOString(),
      license_id: payload.licenseId,
      token: payload.licenseToken,
      registered_at: new Date().toISOString(),
      server: baseUrl
    },
    online: true,
    server_response: payload
  };
  setSetting('licence_json', JSON.stringify(stored));
  setSetting('activation_server_url', baseUrl);
  setSetting('last_registered_at', new Date().toISOString());
  return json;
}

async function onlineHandshake(customUrl) {
  const baseUrl = (customUrl || getSetting('activation_server_url') || DEFAULT_SERVER_URL).replace(/\/+$/, '');
  const mid = machineId();
  const body = {
    hardwareGuid: mid,
    installationId: mid,
    deviceName: os.hostname(),
    appVersion: '3.0.0',
    osVersion: `${process.platform} ${os.release()} (${os.arch()})`,
    clientTimestamp: new Date().toISOString(),
    productCode: 'SMARTSTOREPRO'
  };

  const res = await fetch(`${baseUrl}/api/v1/licensing/handshake`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'SmartStorePro-V3/3.0.0' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) throw new Error(`خادم التفعيل غير متاح (${res.status})`);
  return await res.json();
}

module.exports = {
  licenceStatus,
  salesAllowed,
  importLicence,
  onlineActivate,
  onlineHandshake,
  registerClient,
  machineId,
  TRIAL_DAYS,
  DEFAULT_SERVER_URL
};