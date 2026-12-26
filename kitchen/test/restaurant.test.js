// Restaurant billing, shop goods, party orders and upgrading an earlier database.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openDb, migrate } = require('../server/db');
const { bootstrap } = require('../server/bootstrap');
const { createApp } = require('../server/app');
const { priceLines, share, financialYear } = require('../server/pricing');
const { todayIn, addDays } = require('../server/util');

const PINS = { owner: '482915', cashier: '739201', waiter: '605827', kitchen: '918273', counter: '564738' };
const TODAY = todayIn('Asia/Kolkata');

let db;
let server;
let base;
const ids = {};

function client() {
  let cookie = '';
  async function call(method, url, body) {
    const res = await fetch(base + url, {
      method,
      headers: { ...(cookie && { cookie }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await res.text();
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? JSON.parse(text) : text };
  }
  return {
    get: (p) => call('GET', p),
    post: (p, b) => call('POST', p, b || {}),
    put: (p, b) => call('PUT', p, b),
    patch: (p, b) => call('PATCH', p, b),
  };
}

const owner = client();
const cashier = client();
const waiter = client();
const kitchen = client();
const counter = client();

const stock = async (id) => (await owner.get('/api/stock')).body.items.find((i) => i.id === id).qty;
const bill = async (id, query = '') => (await cashier.get(`/api/bills/${id}${query}`)).body;
const tickets = async () => (await kitchen.get('/api/orders?view=kitchen')).body.orders;
const cook = async (billId, ...steps) => {
  for (const order of (await tickets()).filter((o) => o.billId === billId && o.status === 'new')) {
    let from = 'new';
    for (const to of steps) {
      assert.equal((await kitchen.patch(`/api/orders/${order.id}/status`, { status: to, from })).status, 200);
      from = to;
    }
  }
};
const settle = (id, total, extra = {}) =>
  cashier.post(`/api/bills/${id}/settle`, { payments: [{ method: 'cash', amount: total }], expectedTotal: total, ...extra });

const ok = (res, status = 200) => {
  assert.equal(res.status, status, JSON.stringify(res.body));
  return res.body;
};

test.before(async () => {
  const url = process.env.TEST_DATABASE_URL;
  if (url && !new URL(url).pathname.includes('test')) throw new Error('TEST_DATABASE_URL must name a test database');
  // A second database name keeps the two test files from wiping each other on a real server.
  const own = url && new URL(url);
  if (own) own.pathname = `${own.pathname}_restaurant`;
  if (own) {
    const admin = await openDb({ url });
    const name = own.pathname.slice(1);
    if (!(await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name])).length) {
      await admin.query(`CREATE DATABASE "${name}"`);
    }
    await admin.close();
  }
  db = await openDb({ url: own?.href });
  if (own) await db.exec('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  await bootstrap(db, { demo: false, env: { OWNER_PIN: PINS.owner } });
  server = createApp({ db }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  server.closeAllConnections();
  await db.close();
});

test('bill arithmetic never loses a paisa', () => {
  assert.deepEqual(share(100, [1, 1, 1]), [34, 33, 33]);
  assert.deepEqual(share(0, [5, 5]), [0, 0]);
  const money = priceLines(
    [
      { price: 20000, qty: 1, gstRate: 5, taxIncl: false }, // food, GST on top
      { price: 2000, qty: 2, gstRate: 18, taxIncl: true }, // packaged, GST inside the MRP
    ],
    { discountType: 'percent', discountValue: 10 }
  );
  assert.equal(money.subtotal, 24000);
  assert.equal(money.discount, 2400);
  assert.deepEqual(money.lines, [
    { disc: 2000, tax: 900, total: 18900 },
    { disc: 400, tax: 549, total: 3600 },
  ]);
  assert.equal(financialYear('2026-03-31'), '25-26');
  assert.equal(financialYear('2026-04-01'), '26-27');
});

test('restaurant staff sign in with their own roles', async () => {
  ok(await owner.post('/api/login', { pin: PINS.owner }));
  for (const role of ['cashier', 'waiter', 'kitchen', 'counter']) {
    ok(await owner.post('/api/users', { name: role, role, pin: PINS[role] }), 201);
  }
  for (const [who, role] of [[cashier, 'cashier'], [waiter, 'waiter'], [kitchen, 'kitchen'], [counter, 'counter']]) {
    ok(await who.post('/api/login', { pin: PINS[role] }));
  }
});

test('set up tables, a menu and shop goods', async () => {
  ok(await owner.put('/api/settings', { taxRate: 5, upiId: 'kitchen@invalid' }));
  ids.paneer = ok(await owner.post('/api/items', { name: 'Paneer', unit: 'kg', qty: 5, cost: 40000 }), 201).id;
  ids.curry = ok(
    await owner.post('/api/dishes', {
      brandId: 1, name: 'Paneer Curry', price: 20000, outletPrice: 24000, diet: 'veg',
      recipe: [{ itemId: ids.paneer, qty: 0.2 }],
    }),
    201
  ).id;
  ids.water = ok(
    await owner.post('/api/products', { name: 'Water 1L', price: 2000, gstRate: 18, barcode: '890001', hsn: '2201', qty: 10, cost: 1100 }),
    201
  ).id;
  ids.namkeen = ok(
    await owner.post('/api/products', { name: 'Namkeen', price: 40000, gstRate: 5, unit: 'kg', qty: 3, cost: 25000 }),
    201
  ).id;
  assert.equal((await owner.post('/api/products', { name: 'Copy', price: 100, barcode: '890001' })).status, 409);
  ids.table = ok(await cashier.post('/api/tables', { name: 'T1', seats: 4 }), 201).id;
  ids.table2 = ok(await cashier.post('/api/tables', { name: 'T2', seats: 2 }), 201).id;

  const catalog = ok(await waiter.get('/api/pos/catalog'));
  const find = (id) => catalog.items.find((i) => i.id === id);
  assert.equal(find(ids.curry).price, 24000); // restaurant price
  assert.equal(find(ids.water).barcode, '890001');
  assert.equal(find(ids.water).cost, undefined);
  ids.waterItem = ok(await owner.get('/api/products')).find((p) => p.id === ids.water).itemId;
  ids.namkeenItem = ok(await owner.get('/api/products')).find((p) => p.id === ids.namkeen).itemId;

  // Shop goods are not on the delivery or online menu.
  assert.equal(ok(await counter.get('/api/menu')).dishes.length, 1);
  assert.equal((await counter.post('/api/orders', { source: 'walkin', lines: [{ dishId: ids.water, qty: 1 }] })).status, 400);
});

test('a waiter opens a table; food goes to the kitchen, bottles leave stock at once', async () => {
  const made = ok(
    await waiter.post('/api/pos/rounds', {
      tableId: ids.table,
      guests: 2,
      note: 'Less spicy',
      lines: [{ dishId: ids.curry, qty: 2, price: 1 }, { dishId: ids.water, qty: 2 }],
    }),
    201
  );
  ids.bill = made.billId;
  assert.equal(await stock(ids.waterItem), 8);
  assert.equal(await stock(ids.paneer), 5); // not until the stove is lit

  const [ticket] = await tickets();
  assert.equal(ticket.tableName, 'T1');
  assert.equal(ticket.note, 'Less spicy');
  assert.deepEqual(ticket.lines.map((l) => [l.name, l.qty]), [['Paneer Curry', 2]]);
  assert.equal(ticket.total, undefined);

  // The same table again adds to the same bill.
  const again = ok(await waiter.post('/api/pos/rounds', { tableId: ids.table, lines: [{ dishId: ids.curry, qty: 1 }] }), 201);
  assert.equal(again.billId, ids.bill);

  const view = await bill(ids.bill);
  assert.equal(view.subtotal, 76000);
  assert.equal(view.tax, 3600 + Math.round(4000 - (4000 * 100) / 118)); // 5% on food, 18% inside the MRP
  assert.equal(view.payable % 100, 0);
  assert.equal(view.items.find((i) => i.name === 'Paneer Curry').qty, 3);

  const floor = ok(await waiter.get('/api/pos/floor'));
  assert.equal(floor.tables[0].bill.id, ids.bill);
  assert.equal(floor.tables[1].bill, null);
});

test('restaurant roles stay inside the restaurant', async () => {
  for (const path of ['/api/orders', '/api/home', '/api/reports', '/api/stock', '/api/customers/5000000009', '/api/parties', '/api/bills']) {
    assert.equal((await waiter.get(path)).status, 403, path);
  }
  for (const path of ['/api/home', '/api/reports', '/api/users', '/api/settings']) {
    assert.equal((await cashier.get(path)).status, 403, path);
  }
  for (const path of ['/api/pos/floor', `/api/bills/${ids.bill}`]) {
    assert.equal((await kitchen.get(path)).status, 403, path);
    assert.equal((await counter.get(path)).status, 403, path);
  }
  assert.equal((await waiter.post(`/api/bills/${ids.bill}/settle`, {})).status, 403);
  assert.equal((await waiter.post(`/api/bills/${ids.bill}/cancel`, {})).status, 403);
  assert.equal((await waiter.post('/api/tables', { name: 'X' })).status, 403);
  assert.equal((await cashier.post('/api/products', { name: 'X', price: 100 })).status, 403);
  // The cashier's kitchen view carries no delivery customers.
  assert.ok((await cashier.get('/api/orders')).body.orders.every((o) => o.customerPhone === undefined));
  const [ticket] = await tickets();
  assert.equal((await waiter.patch(`/api/orders/${ticket.id}/status`, { status: 'cooking', from: 'new' })).status, 403);
  assert.equal((await owner.patch(`/api/orders/${ticket.id}/status`, { status: 'cancelled', from: 'new' })).status, 409);
  assert.equal((await owner.patch(`/api/orders/${ticket.id}/pay`, { payment: 'cash' })).status, 409);
});

test('cancelling before cooking costs nothing; after cooking it is waste', async () => {
  let view = await bill(ids.bill);
  const second = view.lines.filter((l) => l.name === 'Paneer Curry')[1];
  ok(await cashier.post(`/api/bills/${ids.bill}/cancel`, { lineId: second.id, qty: 1, reason: 'Changed mind' }));
  assert.equal(await stock(ids.paneer), 5);

  await cook(ids.bill, 'cooking', 'ready');
  assert.equal(await stock(ids.paneer), 4.6);
  view = await bill(ids.bill);
  const curry = view.lines.find((l) => l.name === 'Paneer Curry');
  ok(await cashier.post(`/api/bills/${ids.bill}/cancel`, { lineId: curry.id, qty: 1, reason: 'Spilt' }));
  assert.equal(await stock(ids.paneer), 4.6); // already cooked
  const water = (await bill(ids.bill)).lines.find((l) => l.name === 'Water 1L');
  ok(await cashier.post(`/api/bills/${ids.bill}/cancel`, { lineId: water.id, qty: 1 }));
  assert.equal(await stock(ids.waterItem), 9); // unopened bottle back on the shelf

  const usage = ok(await owner.get('/api/reports')).usage.find((u) => u.id === ids.paneer);
  assert.deepEqual([usage.restaurant, usage.wasted], [0.2, 0.2]);
  assert.equal((await waiter.patch(`/api/orders/${curry.orderId}/status`, { status: 'done', from: 'ready' })).status, 200);
});

test('paying: discount, split cash and UPI, and a numbered invoice', async () => {
  const view = await bill(ids.bill, '?discountType=percent&discountValue=10');
  assert.equal(view.subtotal, 26000);
  assert.equal(view.discount, 2600);
  const total = view.payable;
  assert.match(view.upi.link, /upi:\/\/pay\?pa=kitchen@invalid/);

  const base_ = { discountType: 'percent', discountValue: 10, expectedTotal: total };
  assert.equal((await cashier.post(`/api/bills/${ids.bill}/settle`, { ...base_, payments: [{ method: 'cash', amount: total - 100 }] })).status, 400);
  assert.equal((await settle(ids.bill, total + 100, { discountType: 'percent', discountValue: 10 })).status, 409);
  const paid = ok(
    await cashier.post(`/api/bills/${ids.bill}/settle`, {
      ...base_,
      payments: [{ method: 'cash', amount: 10000 }, { method: 'upi', amount: total - 10000 }],
      customerPhone: '5000000009',
      customerName: 'Test Diner',
    })
  );
  assert.equal(paid.invoiceNo, `${financialYear(TODAY)}/000001`);
  assert.equal((await settle(ids.bill, total)).status, 409);
  assert.equal((await waiter.post('/api/pos/rounds', { billId: ids.bill, lines: [{ dishId: ids.curry, qty: 1 }] })).status, 409);

  const after = await bill(ids.bill);
  assert.equal(after.status, 'paid');
  assert.equal(after.total ?? after.payable, total);
  assert.equal(after.taxes.reduce((n, t) => n + t.tax, 0), after.tax);
  const report = ok(await owner.get('/api/reports'));
  assert.equal(report.discounts, 2600);
  assert.equal(report.gross, total);
  assert.equal(report.sales, total - after.tax);
  assert.equal(report.collected.find((c) => c.method === 'cash').amount, 10000);
  assert.equal(ok(await cashier.get('/api/dayclose')).cashFrom.restaurant, 10000);
  // The table is free again.
  assert.equal(ok(await waiter.get('/api/pos/floor')).tables[0].bill, null);
});

test('a counter sale can be held and paid later, sold by weight', async () => {
  const held = ok(
    await cashier.post('/api/pos/rounds', { lines: [{ dishId: ids.namkeen, qty: 0.25 }, { dishId: ids.water, qty: 1 }] }),
    201
  ).billId;
  assert.equal(await stock(ids.namkeenItem), 2.75);
  assert.equal((await tickets()).filter((o) => o.billId === held).length, 0); // nothing to cook
  assert.equal((await cashier.post('/api/pos/rounds', { lines: [{ dishId: ids.water, qty: 0.5 }] })).status, 400);
  assert.equal(ok(await cashier.get('/api/pos/floor')).counter[0].id, held);
  const view = await bill(held);
  assert.equal(view.payable, 12000); // 250 g at ₹400 + ₹20, GST inside
  // Part cash: the UPI code asks only for what is left.
  const split = await bill(held, '?discountType=amount&discountValue=0&upiAmount=7000');
  assert.match(split.upi.link, /&am=70\.00&/);
  assert.match((await bill(held)).upi.link, /&am=120\.00&/);
  assert.equal(ok(await settle(held, 12000)).invoiceNo, `${financialYear(TODAY)}/000002`);
  ids.sale = held;
});

test('a return gives money back once, and unopened goods go back on the shelf', async () => {
  const view = await bill(ids.sale);
  const water = view.lines.find((l) => l.name === 'Water 1L');
  const before = await stock(ids.waterItem);
  const cost = async () => ok(await owner.get('/api/reports')).foodCost;
  const costBefore = await cost();
  const refund = ok(
    await cashier.post(`/api/bills/${ids.sale}/refund`, { lines: [{ lineId: water.id, qty: 1, restock: true }], method: 'cash', reason: 'Wrong item' })
  );
  assert.equal(refund.amount, 2000);
  assert.match(refund.creditNo, /^CN\d\d-\d\d\/000001$/);
  assert.equal(await stock(ids.waterItem), before + 1);
  assert.equal(await cost(), costBefore - 1100); // the bottle is back, so it cost nothing
  assert.equal(
    (await cashier.post(`/api/bills/${ids.sale}/refund`, { lines: [{ lineId: water.id, qty: 1 }], method: 'cash' })).status,
    400
  );
  assert.equal(ok(await cashier.get('/api/dayclose')).cashFrom.restaurant, 10000 + 12000 - 2000);
  const csv = (await owner.get('/api/export/invoices.csv')).body;
  assert.match(csv, /credit note for \d\d-\d\d\/000002/);
});

test('cancelling a whole bill frees the table', async () => {
  const made = ok(await waiter.post('/api/pos/rounds', { tableId: ids.table2, lines: [{ dishId: ids.water, qty: 3 }] }), 201);
  const before = await stock(ids.waterItem);
  ok(await cashier.post(`/api/bills/${made.billId}/cancel`, { reason: 'Left' }));
  assert.equal(await stock(ids.waterItem), before + 3);
  assert.equal(ok(await waiter.get('/api/pos/floor')).tables[1].bill, null);
  assert.equal((await bill(made.billId)).status, 'void');
});

test('a party booking: advance, shopping list, kitchen and balance', async () => {
  const eventDate = addDays(TODAY, 3);
  const id = ok(
    await counter.post('/api/parties', {
      eventDate, time: '19:30', name: 'Party Host', phone: '5000000008', guests: 30,
      lines: [{ dishId: ids.curry, qty: 40, price: 18000 }],
      discount: 20000,
    }),
    201
  ).id;
  let party = ok(await counter.get(`/api/parties/${id}`));
  assert.equal(party.total, 735000); // (40 × 180 − 200) + 5%
  assert.equal(party.status, 'quote');
  const paneer = party.ingredients.find((i) => i.itemId === ids.paneer);
  assert.equal(paneer.need, 8);
  assert.equal(paneer.short, Math.round((8 - paneer.stock) * 1000) / 1000);
  assert.equal((await counter.post(`/api/parties/${id}/kitchen`)).status, 409);

  ok(await counter.post(`/api/parties/${id}/payments`, { method: 'upi', amount: 200000 }), 201);
  assert.equal((await counter.post(`/api/parties/${id}/payments`, { method: 'upi', amount: 600000 })).status, 400);
  party = ok(await counter.get(`/api/parties/${id}`));
  assert.deepEqual([party.status, party.paid, party.due], ['confirmed', 200000, 535000]);

  const before = await stock(ids.paneer);
  ok(await counter.post(`/api/parties/${id}/kitchen`), 201);
  const ticket = (await tickets()).find((o) => o.partyId === id);
  assert.equal(ticket.source, 'party');
  assert.equal(ticket.lines[0].qty, 40);
  ok(await kitchen.patch(`/api/orders/${ticket.id}/status`, { status: 'cooking', from: 'new' }));
  assert.equal(await stock(ids.paneer), Math.round((before - 8) * 1000) / 1000);
  assert.equal(ok(await owner.get('/api/reports')).usage.find((u) => u.id === ids.paneer).party, 8);
  ok(await counter.post(`/api/parties/${id}/payments`, { method: 'cash', amount: 535000 }), 201);
  assert.equal(ok(await counter.get('/api/dayclose')).cashFrom.party, 535000);
  // Party and table money is never counted twice as kitchen orders.
  assert.equal(ok(await counter.get('/api/dayclose')).cashFrom.kitchen, 0);
  assert.equal(ok(await counter.get('/api/home')).unpaid.n, 0);
});

test('direct kitchen orders get invoice numbers in the same series', async () => {
  const made = ok(await counter.post('/api/orders', { source: 'phone', lines: [{ dishId: ids.curry, qty: 1 }] }), 201);
  ok(await counter.patch(`/api/orders/${made.id}/pay`, { payment: 'upi' }));
  ok(await counter.patch(`/api/orders/${made.id}/pay`, {}));
  ok(await counter.patch(`/api/orders/${made.id}/pay`, { payment: 'cash' }));
  const order = ok(await counter.get(`/api/orders/${made.id}/bill`)).order;
  assert.match(order.invoiceNo, /^\d\d-\d\d\/000004$/); // 1-2 bills, 3 the party, this is 4
});

test('packing material is used for takeaway, not for food served at a table', async () => {
  const box = ok(await owner.post('/api/items', { name: 'Box', unit: 'pcs', qty: 50, cost: 800, packing: true }), 201).id;
  const rice = ok(await owner.post('/api/items', { name: 'Rice', unit: 'kg', qty: 10, cost: 9000 }), 201).id;
  const dish = ok(
    await owner.post('/api/dishes', {
      brandId: 1, name: 'Jeera Rice', price: 12000, diet: 'veg',
      recipe: [{ itemId: rice, qty: 0.2 }, { itemId: box, qty: 1 }],
    }),
    201
  ).id;
  const table = ok(await waiter.post('/api/pos/rounds', { tableId: ids.table2, lines: [{ dishId: dish, qty: 2 }] }), 201).billId;
  await cook(table, 'cooking');
  const lineCost = async (billId) =>
    (await db.query('SELECT l.cost FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.bill_id = $1', [billId]))[0].cost;
  assert.equal(await lineCost(table), 1800); // rice only
  assert.equal(await stock(rice), 9.6);
  assert.equal(await stock(box), 50);
  const takeaway = ok(await cashier.post('/api/pos/rounds', { lines: [{ dishId: dish, qty: 3 }] }), 201).billId;
  await cook(takeaway, 'cooking');
  assert.equal(await lineCost(takeaway), 2600); // rice and a box
  assert.equal(await stock(rice), 9);
  assert.equal(await stock(box), 47);
});

test('an earlier database upgrades in place and keeps its records', async () => {
  const old = await openDb({});
  // The first version of the database, filled the way the first version filled it.
  await old.exec(fs.readFileSync(path.join(__dirname, '..', 'server', 'schema.sql'), 'utf8'));
  await old.exec(`
    INSERT INTO users (name, role, pin_salt, pin_hash) VALUES ('Owner','owner','a','b');
    INSERT INTO brands (name) VALUES ('Old Brand');
    INSERT INTO dishes (brand_id, name, price) VALUES (1,'Old Dish',10000);
    INSERT INTO items (name, unit, qty) VALUES ('Rice','kg',7);
    INSERT INTO orders (number, day, source, status, subtotal, tax, total, payment, paid_day)
      VALUES (1,'2026-01-05','walkin','done',20000,1000,21000,'cash','2026-01-05');
    INSERT INTO order_lines (order_id, dish_id, name, price, qty) VALUES (1,1,'Old Dish',10000,2);
    INSERT INTO stock_moves (item_id, kind, qty, day) VALUES (1,'open',7,'2026-01-05');
  `);
  await migrate(old);
  await migrate(old); // starting the server again changes nothing
  const [line] = await old.query('SELECT qty, gst_rate, tax, total, kind FROM order_lines');
  assert.deepEqual(line, { qty: 2, gst_rate: 5, tax: 1000, total: 21000, kind: 'food' });
  assert.equal((await old.query('SELECT qty FROM items'))[0].qty, 7);
  assert.equal((await old.query('SELECT in_restaurant AND in_delivery AS both FROM brands'))[0].both, true);
  await old.query(`INSERT INTO users (name, role, pin_salt, pin_hash) VALUES ('W','waiter','a','b')`);
  assert.equal((await old.query('SELECT MAX(version) AS v FROM schema_version'))[0].v, 2);
  // A real business is left alone: sample restaurant data is only for sample installs.
  await bootstrap(old, { demo: false, env: { SAMPLE_DATA: '1' } });
  assert.equal((await old.query('SELECT COUNT(*) AS n FROM dining_tables'))[0].n, 0);
  await old.close();
});
