/* SMART STORE PRO v2 — هيكل مشترك: جلسة، تنقّل، أدوات عرض — EL GOLEA DEV */
'use strict';

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'خطأ في الخادم');
  return data;
}
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* المبالغ: الخادم يتعامل بالسنتيم — العرض بالدينار */
const fmt = (cents) => (Number(cents || 0) / 100).toLocaleString('fr-DZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' دج';
const fmtShort = (cents) => (Number(cents || 0) / 100).toLocaleString('fr-DZ', { maximumFractionDigits: 0 }) + ' دج';
const toCents = (dzd) => Math.round((parseFloat(dzd) || 0) * 100);
const dz = (cents) => (Number(cents || 0) / 100).toFixed(2);
const fdate = (iso) => iso ? new Date(String(iso).replace(' ', 'T')).toLocaleString('fr-DZ', { dateStyle: 'short', timeStyle: 'short' }) : '—';

function toast(msg, type = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.innerHTML = `<span class="material-symbols-outlined">${type === 'err' ? 'error' : type === 'ok' ? 'check_circle' : 'info'}</span> ${esc(msg)}`;
  $('#toasts').appendChild(t);
  setTimeout(() => t.remove(), 4200);
}

/* أصوات تفاعلية (WebAudio) */
let _ac = null;
function beep(freq = 880, dur = 0.07, type = 'sine', gain = 0.06) {
  try {
    _ac = _ac || new (window.AudioContext || window.webkitAudioContext)();
    const o = _ac.createOscillator(), g = _ac.createGain();
    o.type = type; o.frequency.value = freq; g.gain.value = gain;
    o.connect(g); g.connect(_ac.destination);
    o.start(); o.stop(_ac.currentTime + dur);
  } catch (_) {}
}
const sndScan = () => beep(1320, 0.06);
const sndOk = () => { beep(880, 0.08); setTimeout(() => beep(1318, 0.12), 85); };
const sndErr = () => beep(196, 0.18, 'square', 0.05);

function openModal(id) { $('#' + id).classList.add('open'); }
function closeModal(id) { $('#' + id).classList.remove('open'); }

const NAV = [
  { href: 'analytics.html', icon: 'dashboard', label: 'لوحة القيادة', admin: true },
  { href: 'index.html', icon: 'point_of_sale', label: 'الكاشير' },
  { href: 'inventory.html', icon: 'inventory_2', label: 'المخزون والمنتجات' },
  { href: 'purchases.html', icon: 'local_shipping', label: 'المشتريات' },
  { href: 'customers.html', icon: 'group', label: 'الزبائن والديون' },
  { href: 'suppliers.html', icon: 'factory', label: 'الموردون' },
  { href: 'cash.html', icon: 'receipt_long', label: 'الصندوق والفواتير' },
  { href: 'settings.html', icon: 'settings', label: 'الإعدادات', admin: true },
];

let ME = null;
async function guard(pageTitle) {
  try {
    const st = await api('/api/setup/status');
    if (st.needs_setup) { location.href = 'setup.html'; return null; }
  } catch (_) {}
  let data;
  try { data = await api('/api/me'); }
  catch (_) { location.href = 'login.html'; return null; }
  ME = data;
  const page = location.pathname.split('/').pop() || 'index.html';
  const lic = data.licence;
  const licChip = lic.state === 'active' ? `<span class="chip">ترخيص ${esc(lic.plan || '')} فعّال</span>`
    : lic.state === 'trial' ? `<span class="chip warn">فترة تجريبية — بقي ${lic.days_left} يوم</span>`
    : lic.state === 'grace' ? `<span class="chip warn">سماح — بقي ${lic.days_left} يوم</span>`
    : `<span class="chip bad">الترخيص منتهٍ — البيع متوقف</span>`;
  document.body.insertAdjacentHTML('afterbegin', `
  <div class="layout">
    <aside class="sidebar">
      <div class="brand">
        <div class="logo">
          <span class="mark"><span class="material-symbols-outlined">storefront</span></span>
          <div class="logo-text">SMART STORE <span style="color:var(--gold);font-weight:900">PRO <span style="font-size:12px;background:rgba(201,162,39,0.2);padding:1px 6px;border-radius:6px">V3</span></span></div>
        </div>
        <small id="sb-store">…</small>
      </div>
      <nav class="nav">
        ${NAV.filter(n => !n.admin || data.user.role === 'admin').map(n =>
          `<a href="${n.href}" class="${page === n.href ? 'active' : ''}"><span class="material-symbols-outlined">${n.icon}</span><span class="lbl">${n.label}</span></a>`).join('')}
        <a href="#" id="nav-logout"><span class="material-symbols-outlined">logout</span><span class="lbl">تسجيل الخروج</span></a>
      </nav>
      <div class="foot">
        <div style="font-weight:700;color:#fff">EL GOLEA DEV</div>
        <small style="opacity:0.75">نظام إدارة نقاط البيع V3.0</small>
      </div>
    </aside>
    <div class="main">
      <header class="topbar">
        <h1>${esc(pageTitle)}</h1>
        <div class="spacer"></div>
        ${licChip}
        <span class="chip ${data.session ? '' : 'grey'}" title="جلسة الصندوق">${data.session ? '● الجلسة مفتوحة' : '○ لا جلسة مفتوحة'}</span>
        <div class="userchip">
          <span class="avatar">${esc(data.user.name.trim()[0] || '؟')}</span>
          <span><b>${esc(data.user.name)}</b><small>${data.user.role === 'admin' ? 'مدير المتجر' : 'كاشير'}</small></span>
        </div>
      </header>
      <main class="content" id="page-content"></main>
    </div>
  </div>
  <div id="toasts"></div>`);
  const content = $('#page-content');
  const tpl = $('#page-tpl');
  if (tpl) { content.append(...[...tpl.content.childNodes].map(n => document.importNode(n, true))); tpl.remove(); }
  $('#nav-logout').addEventListener('click', async (e) => {
    e.preventDefault();
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    location.href = 'login.html';
  });
  api('/api/settings').then(s => { const el = $('#sb-store'); if (el && s.store_name) el.textContent = s.store_name; }).catch(() => {});
  return data;
}

/* طباعة بصرية عبر تعريف الويندوز (عربية مثالية) — مسار مكمّل للطباعة الحرارية */
function printReceiptVisual(sale, items, settings) {
  const w = window.open('', '_blank', 'width=340,height=640');
  const rows = items.map(it => `<tr><td>${esc(it.name_snapshot)}</td><td class="c">${it.qty}×${fmt(it.price_cents)}</td><td class="l">${fmt(it.total_cents)}</td></tr>`).join('');
  w.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(sale.invoice_no)}</title>
  <style>body{font-family:'Almarai',sans-serif;width:300px;margin:0 auto;color:#000;font-size:13px}
  h2{text-align:center;margin:4px 0} .c{text-align:center}.l{text-align:left} table{width:100%;border-collapse:collapse}
  td{padding:3px 2px;border-bottom:1px dashed #999} .tot{font-size:16px;font-weight:800} hr{border:none;border-top:2px solid #000}
  @media print{@page{margin:4mm}}</style></head><body>
  <h2>${esc(settings.store_name || 'SMART STORE PRO')}</h2>
  <div class="c">${esc(settings.store_address || '')}<br>هاتف: ${esc(settings.store_phone || '')}<br>RC: ${esc(settings.store_rc || '-')} — NIF: ${esc(settings.store_nif || '-')}</div>
  <hr><div>فاتورة: <b>${esc(sale.invoice_no)}</b><br>التاريخ: ${fdate(sale.created_at)}${sale.customer_name ? '<br>الزبون: ' + esc(sale.customer_name) : ''}</div>
  <table>${rows}</table>
  ${sale.discount_cents ? `<div>التخفيض: -${fmt(sale.discount_cents)}</div>` : ''}
  <div class="tot">المجموع: ${fmt(sale.total_cents)}</div>
  ${sale.pay_type === 'credit' ? '<div><b>بيع بالدين</b></div>' : `<div>المدفوع: ${fmt(sale.paid_cents)} — الباقي: ${fmt(sale.change_cents)}</div>`}
  <hr><div class="c">${esc(settings.receipt_footer || 'شكراً على زيارتكم')}</div>
  <script>onload=()=>setTimeout(()=>{print();},250)<\/script></body></html>`);
  w.document.close();
}
