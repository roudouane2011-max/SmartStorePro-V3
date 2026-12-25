'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { after, before, test } = require('node:test');

const projectDir = path.resolve(__dirname, '..');
let tempDir;
let serverProcess;
let baseUrl;
let adminCookie;
let cashierCookie;
let productId;
let customerId;
let supplierId;

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve, reject) => probe.listen(0, '127.0.0.1', resolve).once('error', reject));
  const { port } = probe.address();
  await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()));
  return port;
}

async function request(route, { cookie, method = 'GET', body } = {}) {
  const response = await fetch(`${baseUrl}${route}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null, response };
}

async function login(username, password) {
  const result = await request('/api/auth/login', { method: 'POST', body: { username, password } });
  assert.equal(result.status, 200);
  assert.equal(Object.hasOwn(result.data, 'token'), false);
  const cookie = result.response.headers.get('set-cookie')?.match(/ssp_session=[^;]+/)?.[0];
  assert.ok(cookie, 'login must set the HttpOnly session cookie');
  return cookie;
}

before(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartstore-integrity-'));
  const port = await freePort();
  baseUrl = `http://127.0.0.1:${port}`;
  serverProcess = spawn(process.execPath, ['server.js'], {
    cwd: projectDir,
    env: { ...process.env, PORT: String(port), SMARTSTORE_DATA_DIR: tempDir },
    stdio: 'ignore',
  });

  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (serverProcess.exitCode !== null) throw new Error(`test server exited with ${serverProcess.exitCode}`);
    try {
      const response = await fetch(`${baseUrl}/api/setup/status`);
      if (response.ok) { ready = true; break; }
    } catch (_) {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(ready, 'test server did not become ready');

  const setup = await request('/api/setup', {
    method: 'POST',
    body: { admin_name: 'Test Admin', admin_username: 'admin', admin_password: 'admin123', store_name: 'Test Store' },
  });
  assert.equal(setup.status, 200);
  adminCookie = await login('admin', 'admin123');

  const cashier = await request('/api/users', {
    method: 'POST', cookie: adminCookie,
    body: { name: 'Test Cashier', username: 'cashier', password: 'cash123', role: 'cashier' },
  });
  assert.equal(cashier.status, 200);
  cashierCookie = await login('cashier', 'cash123');

  const customer = await request('/api/customers', {
    method: 'POST', cookie: adminCookie,
    body: { name: 'Test Customer', credit_limit_cents: 5000 },
  });
  assert.equal(customer.status, 200);
  customerId = customer.data.id;

  const supplier = await request('/api/suppliers', {
    method: 'POST', cookie: adminCookie, body: { name: 'Test Supplier' },
  });
  assert.equal(supplier.status, 200);
  supplierId = supplier.data.id;

  const product = await request('/api/products', {
    method: 'POST', cookie: adminCookie,
    body: { name: 'Test Product', cost_cents: 50, price_cents: 100, stock_qty: 2 },
  });
  assert.equal(product.status, 200);
  productId = product.data.id;
});

after(async () => {
  if (serverProcess && serverProcess.exitCode === null) {
    await new Promise((resolve) => {
      const timeout = setTimeout(resolve, 5000);
      serverProcess.once('exit', () => { clearTimeout(timeout); resolve(); });
      serverProcess.kill();
    });
  }
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
});

test('cashier cannot create or modify products, adjust stock, buy, or settle suppliers', async () => {
  assert.equal((await request('/api/products', {
    method: 'POST', cookie: cashierCookie,
    body: { name: 'Unauthorized', cost_cents: 1, price_cents: 2, stock_qty: 1 },
  })).status, 403);
  assert.equal((await request(`/api/products/${productId}`, {
    method: 'PUT', cookie: cashierCookie, body: { cost_cents: 1 },
  })).status, 403);
  assert.equal((await request(`/api/products/${productId}/adjust`, {
    method: 'POST', cookie: cashierCookie, body: { qty_delta: 1 },
  })).status, 403);
  assert.equal((await request('/api/purchases', {
    method: 'POST', cookie: cashierCookie,
    body: { items: [{ product_id: productId, qty: 1, cost_cents: 50 }], paid_cents: 0 },
  })).status, 403);
  assert.equal((await request(`/api/suppliers/${supplierId}/payment`, {
    method: 'POST', cookie: cashierCookie, body: { amount_cents: 1 },
  })).status, 403);
});

test('login errors do not expose internal server details', async () => {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{invalid json',
  });
  assert.equal(response.status, 400);
  const data = await response.json();
  assert.deepEqual(data, { error: 'JSON غير صالح' });
});

test('sale rejects overselling atomically, including repeated product lines', async () => {
  const rejected = await request('/api/sales', {
    method: 'POST', cookie: cashierCookie,
    body: { items: [{ product_id: productId, qty: 1.5 }, { product_id: productId, qty: 1 }] },
  });
  assert.equal(rejected.status, 400);
  const inventory = await request(`/api/products?q=Test%20Product`, { cookie: adminCookie });
  assert.equal(inventory.status, 200);
  assert.equal(inventory.data[0].stock_qty, 2);
  assert.equal((await request('/api/sales', {
    method: 'POST', cookie: cashierCookie,
    body: { items: [{ product_id: productId, qty: 1 }] },
  })).status, 200);
});

test('cashiers cannot read cost snapshots in sale details', async () => {
  const sales = await request('/api/sales', { cookie: cashierCookie });
  assert.equal(sales.status, 200);
  const detail = await request(`/api/sales/${sales.data[0].id}`, { cookie: cashierCookie });
  assert.equal(detail.status, 200);
  assert.equal(Object.hasOwn(detail.data.items[0], 'cost_cents'), false);
});

test('purchase rejects invalid lines and overpayment without partial records', async () => {
  const before = await request('/api/purchases', { cookie: adminCookie });
  for (const body of [
    { items: [{ product_id: productId, qty: -1, cost_cents: 50 }], paid_cents: 0 },
    { items: [{ product_id: productId, qty: 1, cost_cents: 50 }], paid_cents: 51 },
  ]) assert.equal((await request('/api/purchases', { method: 'POST', cookie: adminCookie, body })).status, 400);
  const afterResult = await request('/api/purchases', { cookie: adminCookie });
  assert.equal(afterResult.data.length, before.data.length);

  const valid = await request('/api/purchases', {
    method: 'POST', cookie: adminCookie,
    body: { supplier_id: supplierId, items: [{ product_id: productId, qty: 2, cost_cents: 50 }], paid_cents: 0 },
  });
  assert.equal(valid.status, 200);
});

test('customer and supplier payments cannot exceed their balances', async () => {
  const sale = await request('/api/sales', {
    method: 'POST', cookie: cashierCookie,
    body: { pay_type: 'credit', customer_id: customerId, items: [{ product_id: productId, qty: 1 }] },
  });
  assert.equal(sale.status, 200);
  assert.equal((await request(`/api/customers/${customerId}/payment`, {
    method: 'POST', cookie: cashierCookie, body: { amount_cents: 101 },
  })).status, 400);
  assert.equal((await request(`/api/customers/${customerId}/payment`, {
    method: 'POST', cookie: cashierCookie, body: { amount_cents: 100 },
  })).status, 200);

  assert.equal((await request(`/api/suppliers/${supplierId}/payment`, {
    method: 'POST', cookie: adminCookie, body: { amount_cents: 101 },
  })).status, 400);
  assert.equal((await request(`/api/suppliers/${supplierId}/payment`, {
    method: 'POST', cookie: adminCookie, body: { amount_cents: 100 },
  })).status, 200);
});
