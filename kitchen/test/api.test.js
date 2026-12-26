// End-to-end API tests. Run: npm test
// Against a real server: TEST_DATABASE_URL=postgres://.../kitchen_test npm test
const test = require('node:test');
const assert = require('node:assert/strict');
const { openDb, migrate } = require('../server/db');
const { bootstrap } = require('../server/bootstrap');
const { findUserByPin } = require('../server/auth');
const { createApp } = require('../server/app');

const OWNER = '482915';
const COUNTER = '739201';
const KITCHEN = '605827';

let db;
let server;
let base;

function client() {
  let cookie = '';
  async function call(method, path, body) {
    const res = await fetch(base + path, {
      method,
      headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? JSON.parse(text) : text, headers: res.headers };
  }
  return {
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b || {}),
    put: (p, b) => call('PUT', p, b),
    patch: (p, b) => call('PATCH', p, b),
  };
}

const owner = client();
const counter = client();
const kitchen = client();
const guest = client();
const ids = {};

const stockOf = async (id) => (await owner.get('/api/stock')).body.items.find((i) => i.id === id);
const move = (who, id, status, from) => who.patch(`/api/orders/${id}/status`, { status, from });

test.before(async () => {
  const url = process.env.TEST_DATABASE_URL;
  // These tests wipe the database, so only one with "test" in its name is accepted.
  if (url && !new URL(url).pathname.includes('test')) throw new Error('TEST_DATABASE_URL must name a test database');
  db = await openDb({ url });
  if (url) await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  await bootstrap(db, { demo: false, env: { OWNER_PIN: OWNER } });
  server = createApp({ db }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  server.closeAllConnections();
  await db.close();
});

test('first run refuses a missing or easy owner PIN', async () => {
  const fresh = await openDb({});
  await migrate(fresh);
  await assert.rejects(bootstrap(fresh, { demo: false, env: {} }), /OWNER_PIN/);
  await assert.rejects(bootstrap(fresh, { demo: false, env: { OWNER_PIN: '123456' } }), /easy/);
  await fresh.close();
});

test('sample data can fill a real install, with no demo PINs', async () => {
  const fresh = await openDb({});
  await migrate(fresh);
  await bootstrap(fresh, { demo: false, env: { OWNER_PIN: OWNER, SAMPLE_DATA: '1' } });
  const count = async (table) => (await fresh.query(`SELECT COUNT(*) AS n FROM ${table}`))[0].n;
  assert.equal(await count('users'), 1);
  assert.equal(await count('brands'), 3); // two delivery brands and the dining room
  assert.equal(await count('dishes'), 22); // 12 delivery, 4 house dishes, 6 shop goods
  assert.equal(await count('dining_tables'), 8);
  assert.equal(await count('party_orders'), 2);
  // Invoice numbers have no gaps.
  const numbers = (await fresh.query(`SELECT invoice_no FROM bills WHERE invoice_no IS NOT NULL
    UNION ALL SELECT invoice_no FROM orders WHERE invoice_no IS NOT NULL`)).map((r) => Number(r.invoice_no.split('/')[1]));
  assert.ok(numbers.length > 20);
  assert.equal(Math.max(...numbers), numbers.length);
  // Two tickets on the same day never share a number.
  const clashes = await fresh.query('SELECT day, number FROM orders GROUP BY day, number HAVING COUNT(*) > 1');
  assert.deepEqual(clashes, []);
  assert.ok((await count('orders')) > 50);
  assert.equal(await findUserByPin(fresh.query, '111111'), null);
  assert.equal((await findUserByPin(fresh.query, OWNER)).role, 'owner');
  await fresh.close();
});

test('sign in, create the team, and keep one owner', async () => {
  assert.equal((await guest.get('/api/me')).status, 401);
  assert.equal((await owner.post('/api/login', { pin: OWNER })).status, 200);
  assert.equal((await owner.post('/api/users', { name: 'Counter', role: 'counter', pin: COUNTER })).status, 201);
  assert.equal((await owner.post('/api/users', { name: 'Cook', role: 'kitchen', pin: KITCHEN })).status, 201);
  assert.equal((await owner.post('/api/users', { name: 'Dup', role: 'kitchen', pin: KITCHEN })).status, 409);
  assert.equal((await counter.post('/api/login', { pin: COUNTER })).status, 200);
  assert.equal((await kitchen.post('/api/login', { pin: KITCHEN })).status, 200);
  const demote = await owner.put('/api/users/1', { name: 'Owner', role: 'counter' });
  assert.equal(demote.status, 400);
  assert.match(demote.body.error, /at least one owner/);
});

test('set up GST, commission, stock and a dish with a recipe', async () => {
  const saved = await owner.put('/api/settings', {
    businessName: 'Test Kitchen',
    taxRate: 5,
    upiId: 'kitchen@invalid',
    sources: { swiggy: { commission: 20, charge: false } },
  });
  assert.equal(saved.status, 200);
  const paneer = await owner.post('/api/items', { name: 'Paneer', unit: 'kg', qty: 2, minQty: 1, cost: 40000, expiry: '2099-03-01' });
  ids.paneer = paneer.body.id;
  const dish = await owner.post('/api/dishes', {
    brandId: 1,
    name: 'Paneer Curry',
    price: 20000,
    diet: 'veg',
    recipe: [{ itemId: ids.paneer, qty: 0.2 }],
  });
  assert.equal(dish.status, 201);
  ids.dish = dish.body.id;
  const menu = (await owner.get('/api/menu')).body;
  assert.equal(menu.dishes[0].cost, 8000);
  assert.equal((await counter.get('/api/menu')).body.dishes[0].cost, undefined);
});

test('each role is limited on the server, not only hidden on screen', async () => {
  for (const path of ['/api/reports', '/api/users', '/api/settings', '/api/export/orders.csv']) {
    assert.equal((await counter.get(path)).status, 403, path);
    assert.equal((await kitchen.get(path)).status, 403, path);
  }
  for (const path of ['/api/home', '/api/expenses', '/api/customers/5000000009', '/api/suppliers']) {
    assert.equal((await kitchen.get(path)).status, 403, path);
  }
  assert.equal((await kitchen.post('/api/orders', { source: 'walkin', lines: [] })).status, 403);
  assert.equal((await kitchen.get('/api/stock')).body.items[0].cost, undefined);
});

test('totals come from the server, with GST or commission by source', async () => {
  const walkin = await counter.post('/api/orders', {
    source: 'walkin',
    lines: [{ dishId: ids.dish, qty: 2, price: 1 }],
    phone: '+91 50000 00009',
    customerName: 'Test Person',
    address: '1 Test Road',
    total: 1,
  });
  assert.equal(walkin.status, 201);
  assert.equal(walkin.body.total, 42000); // 2 x 200 + 5% GST
  ids.walkin = walkin.body.id;

  const swiggy = await counter.post('/api/orders', { source: 'swiggy', lines: [{ dishId: ids.dish, qty: 1 }] });
  assert.equal(swiggy.body.total, 20000);
  ids.swiggy = swiggy.body.id;
  const all = (await owner.get('/api/orders')).body.orders;
  const s = all.find((o) => o.id === ids.swiggy);
  assert.deepEqual([s.tax, s.commission, s.payment], [0, 4000, 'app']);
  assert.equal((await counter.get('/api/orders')).body.orders[0].commission, undefined);

  const customer = (await counter.get('/api/customers/5000000009')).body;
  assert.equal(customer.address, '1 Test Road');
  assert.equal(customer.lastOrder.lines[0].qty, 2);
});

test('the kitchen never receives customer or money details', async () => {
  const [order] = (await kitchen.get('/api/orders')).body.orders;
  for (const key of ['customerName', 'customerPhone', 'customerAddress', 'total', 'payment']) {
    assert.equal(order[key], undefined, key);
  }
  assert.equal(order.lines[0].price, undefined);
  assert.equal((await move(kitchen, order.id, 'cancelled')).status, 403);
});

test('stock is used once when cooking starts, and undo puts it back', async () => {
  assert.equal((await move(kitchen, ids.walkin, 'cooking', 'new')).status, 200);
  assert.equal((await stockOf(ids.paneer)).qty, 1.6);
  assert.equal((await move(kitchen, ids.walkin, 'new', 'cooking')).status, 200);
  assert.equal((await stockOf(ids.paneer)).qty, 2);
  await move(kitchen, ids.walkin, 'cooking', 'new');
  await move(kitchen, ids.walkin, 'ready', 'cooking');
  await move(counter, ids.walkin, 'done', 'ready');
  assert.equal((await stockOf(ids.paneer)).qty, 1.6);
});

test('a second tap from an out-of-date screen is refused', async () => {
  assert.equal((await move(kitchen, ids.swiggy, 'cooking', 'new')).status, 200);
  assert.equal((await move(kitchen, ids.swiggy, 'cooking', 'new')).status, 409);
  assert.equal((await move(kitchen, ids.swiggy, 'done', 'cooking')).status, 409);
});

test('food cooked for a cancelled order counts as waste', async () => {
  assert.equal((await move(counter, ids.swiggy, 'cancelled', 'cooking')).status, 200);
  assert.equal((await stockOf(ids.paneer)).qty, 1.4);
  const report = (await owner.get('/api/reports')).body;
  assert.equal(report.orders, 1);
  assert.equal(report.waste, 8000);
  assert.equal(report.foodCost, 16000);
  assert.equal(report.sales, 40000);
  assert.equal(report.profit, 40000 - 16000 - 8000);
});

test('purchases average the cost and keep the earliest expiry', async () => {
  const res = await counter.post('/api/purchases', {
    fromCash: true,
    lines: [{ itemId: ids.paneer, qty: 1.4, amount: 70000, expiry: '2099-01-15' }],
  });
  assert.equal(res.status, 201);
  const item = await stockOf(ids.paneer);
  assert.equal(item.qty, 2.8);
  assert.equal(item.cost, 45000);
  assert.equal(item.expiry, '2099-01-15');
  assert.equal((await kitchen.post(`/api/items/${ids.paneer}/waste`, { qty: 99 })).status, 400);
  assert.equal((await kitchen.post(`/api/items/${ids.paneer}/waste`, { qty: 0.8, note: 'Spoiled' })).status, 200);
  assert.equal((await stockOf(ids.paneer)).low, false);
  const blocked = await owner.put(`/api/items/${ids.paneer}`, { name: 'Paneer', active: false });
  assert.match(blocked.body.error, /Used in recipes/);
});

test('day close compares the drawer with cash sales and cash spending', async () => {
  await counter.patch(`/api/orders/${ids.walkin}/pay`, { payment: 'cash' });
  await counter.post('/api/expenses', { category: 'Gas', amount: 5000, fromCash: true });
  const before = (await counter.get('/api/dayclose')).body;
  assert.deepEqual([before.cashSales, before.cashOut], [42000, 75000]);
  const closed = await counter.post('/api/dayclose', { opening: 100000, counted: 66000 });
  assert.deepEqual(closed.body, { expected: 67000, difference: -1000 });
  assert.equal((await counter.post('/api/dayclose', { opening: 1, counted: 1 })).status, 409);
});

test('online orders are off by default, then wait for the counter', async () => {
  assert.equal((await guest.get('/api/public/menu')).status, 404);
  await owner.put('/api/settings', { onlineOrdering: true });
  const menu = (await guest.get('/api/public/menu')).body;
  assert.equal(menu.dishes[0].cost, undefined);

  const placed = await guest.post('/api/public/orders', {
    name: '=HYPERLINK("http://example.com")',
    phone: '5000000009',
    address: 'Somewhere else',
    lines: [{ dishId: ids.dish, qty: 1 }],
  });
  assert.equal(placed.status, 201);
  const track = (await guest.get(`/api/public/orders/${placed.body.token}`)).body;
  assert.equal(track.status, 'pending');
  assert.equal(track.total, 21000);
  assert.match(track.upi.link, /^upi:\/\/pay\?pa=kitchen@invalid&.*am=210\.00/);
  assert.equal((await guest.get('/api/public/orders/nope')).status, 404);

  const waiting = (await counter.get('/api/orders')).body.orders.find((o) => o.status === 'pending');
  assert.ok(!(await kitchen.get('/api/orders')).body.orders.some((o) => o.id === waiting.id));
  // An unaccepted order must not change a saved customer's details.
  assert.equal((await counter.get('/api/customers/5000000009')).body.address, '1 Test Road');
  assert.equal((await move(kitchen, waiting.id, 'new', 'pending')).status, 403);
  assert.equal((await move(counter, waiting.id, 'new', 'pending')).status, 200);
});

test('unpaid finished orders stay listed, from any day', async () => {
  const made = await counter.post('/api/orders', { source: 'phone', lines: [{ dishId: ids.dish, qty: 1 }] });
  await move(counter, made.body.id, 'ready', 'new');
  await move(counter, made.body.id, 'done', 'ready');
  await db.query(`UPDATE orders SET day = day - 3 WHERE id = $1`, [made.body.id]);
  assert.ok((await counter.get('/api/orders')).body.orders.some((o) => o.id === made.body.id));
  assert.ok(!(await kitchen.get('/api/orders')).body.orders.some((o) => o.id === made.body.id));
  await counter.patch(`/api/orders/${made.body.id}/pay`, { payment: 'upi' });
  assert.ok(!(await counter.get('/api/orders')).body.orders.some((o) => o.id === made.body.id));
});

test('dishes of a removed brand cannot be ordered', async () => {
  const brand = (await owner.post('/api/brands', { name: 'Pop-up' })).body.id;
  const dish = (await owner.post('/api/dishes', { brandId: brand, name: 'Special', price: 100, diet: 'veg' })).body.id;
  await owner.put(`/api/brands/${brand}`, { name: 'Pop-up', active: false });
  const res = await counter.post('/api/orders', { source: 'walkin', lines: [{ dishId: dish, qty: 1 }] });
  assert.equal(res.status, 400);
});

test('sold-out dishes cannot be ordered', async () => {
  assert.equal((await kitchen.patch(`/api/dishes/${ids.dish}/available`, { available: false })).status, 200);
  const res = await counter.post('/api/orders', { source: 'walkin', lines: [{ dishId: ids.dish, qty: 1 }] });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /sold out/);
});

test('CSV export cannot smuggle spreadsheet formulas', async () => {
  const res = await owner.get('/api/export/orders.csv');
  assert.equal(res.status, 200);
  assert.match(res.body, /"'=HYPERLINK\(""http:\/\/example\.com""\)"/);
});

test('forms from other sites are refused', async () => {
  const res = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: 'pin=000000',
  });
  assert.equal(res.status, 415);
});

test('guessing PINs gets locked out', async () => {
  const statuses = [];
  for (let i = 0; i < 6; i += 1) statuses.push((await guest.post('/api/login', { pin: '000000' })).status);
  assert.deepEqual(statuses, [401, 401, 401, 401, 401, 429]);
  assert.equal((await guest.post('/api/login', { pin: OWNER })).status, 429);
});
