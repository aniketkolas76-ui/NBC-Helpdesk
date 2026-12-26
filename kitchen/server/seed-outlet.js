// Made-up restaurant data: tables, shop goods, a week of bills, two open tables and
// two party bookings. Works on a fresh sample install and on one seeded by an older version.
const { getSettings } = require('./settings');
const { changeStatus } = require('./orders');
const { addRound, settleBill, billView } = require('./bills');
const { createProduct } = require('./routes/products');
const { priceLines, roundOff } = require('./pricing');
const { todayIn, addDays } = require('./util');

const TABLES = [
  ['T1', 'Main hall', 2], ['T2', 'Main hall', 4], ['T3', 'Main hall', 4], ['T4', 'Main hall', 4],
  ['T5', 'Main hall', 6], ['T6', 'Main hall', 6], ['T7', 'Terrace', 2], ['T8', 'Terrace', 4],
];

// Served only in the restaurant. name, category, rupees, diet, picture, recipe per plate
const HOUSE_DISHES = [
  ['Masala Dosa', 'Tiffin', 110, 'veg', '🥞', { 'Basmati rice': 0.08, Potatoes: 0.15, Onions: 0.04, 'Cooking oil': 0.02 }],
  ['Tandoori Chicken (half)', 'Starters', 320, 'nonveg', '🍗', { Chicken: 0.35, 'Spice mix': 0.012, 'Cooking oil': 0.02 }],
  ['Masala Chai', 'Drinks', 30, 'veg', '☕', { Milk: 0.12, 'Spice mix': 0.001 }],
  ['Filter Coffee', 'Drinks', 40, 'veg', '☕', { Milk: 0.12, 'Coffee powder': 0.01 }],
];

// Restaurant prices that differ from the delivery price.
const TABLE_PRICES = { 'Paneer Butter Masala': 260, 'Dal Makhani': 210, 'Chicken Biryani': 300, 'Butter Naan': 50 };

// name, unit, MRP rupees, cost rupees, on hand, alert at, GST %, HSN, barcode, picture
const PRODUCTS = [
  ['Mineral water 1L', 'pcs', 20, 11, 48, 24, 5, '2201', '8900000000011', '💧'],
  ['Cola can 300ml', 'pcs', 40, 28, 36, 12, 40, '2202', '8900000000028', '🥤'],
  ['Masala chips 90g', 'pcs', 30, 21, 6, 12, 5, '2008', '8900000000035', '🍟'],
  ['Mango pickle 400g', 'pcs', 140, 95, 14, 6, 5, '2001', '8900000000042', '🫙'],
  ['Butter cookies 250g', 'pcs', 90, 62, 20, 8, 5, '1905', '8900000000059', '🍪'],
  ['Mixture namkeen (loose)', 'kg', 360, 230, 8, 3, 5, '2106', '', '🥨'],
];

async function seedOutlet(db) {
  const q = db.query;
  const settings = await getSettings(q);
  const today = todayIn(settings.timezone);
  const tables = [];
  for (const [name, area, seats] of TABLES) {
    const [row] = await q('INSERT INTO dining_tables (name, area, seats) VALUES ($1,$2,$3) RETURNING id', [name, area, seats]);
    tables.push(row.id);
  }

  const items = new Map((await q('SELECT id, name FROM items WHERE active')).map((i) => [i.name, i.id]));
  const [brand] = await q(
    `INSERT INTO brands (name, emoji, in_delivery) VALUES ('Dining Room', '🍽️', FALSE) RETURNING id`
  );
  for (const [name, category, rupees, diet, emoji, recipe] of HOUSE_DISHES) {
    const [dish] = await q(
      'INSERT INTO dishes (brand_id, name, category, price, diet, emoji) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [brand.id, name, category, rupees * 100, diet, emoji]
    );
    for (const [item, qty] of Object.entries(recipe)) {
      if (items.has(item)) await q('INSERT INTO recipes (dish_id, item_id, qty) VALUES ($1,$2,$3)', [dish.id, items.get(item), qty]);
    }
  }
  for (const [name, rupees] of Object.entries(TABLE_PRICES)) {
    await q(`UPDATE dishes SET outlet_price = $1 WHERE name = $2 AND kind = 'food'`, [rupees * 100, name]);
  }
  for (const [name, unit, mrp, cost, qty, minQty, gstRate, hsn, barcode, emoji] of PRODUCTS) {
    await createProduct(
      q,
      { name, category: 'Shop', emoji, price: mrp * 100, gstRate, hsn, barcode, minQty, cost: cost * 100, expiry: null, supplierId: null },
      { unit, qty, day: today }
    );
  }

  const menu = new Map((await q('SELECT id, name FROM dishes WHERE active')).map((d) => [d.name, d.id]));
  const lines = (list) => list.filter(([name]) => menu.has(name)).map(([name, qty]) => ({ dishId: menu.get(name), qty }));

  const round = async (input) => {
    const bill = await addRound(q, settings, input, 'Sample waiter');
    return bill.id;
  };
  const tickets = (billId) => q(`SELECT id, status FROM orders WHERE bill_id = $1 ORDER BY id`, [billId]);
  const cook = async (billId, steps) => {
    for (const order of await tickets(billId)) {
      if (order.status !== 'new') continue;
      for (const step of steps) await changeStatus(q, settings, order.id, step, null, 'owner');
    }
  };
  const pay = async (billId, method) => {
    const view = await billView(q, billId);
    await settleBill(
      q,
      settings,
      billId,
      {
        discount: { discountType: 'amount', discountValue: 0 },
        payments: [{ method, amount: view.payable }],
        expectedTotal: view.payable,
        customerName: '',
        customerPhone: '',
      },
      'Sample cashier'
    );
  };
  // Moves a bill and everything under it to another time, keeping ticket numbers unique.
  const backdate = async (billId, day, at) => {
    await q('UPDATE bills SET day = $1, paid_day = CASE WHEN paid_day IS NOT NULL THEN $1::date END, paid_at = CASE WHEN paid_at IS NOT NULL THEN $2::timestamptz END, created_at = $2 WHERE id = $3', [day, at, billId]);
    await q('UPDATE payments SET day = $1, created_at = $2 WHERE bill_id = $3', [day, at, billId]);
    for (const order of await tickets(billId)) {
      await q(
        `UPDATE orders SET day = $1, created_at = $2, queued_at = CASE WHEN queued_at IS NOT NULL THEN $2::timestamptz END,
           number = (SELECT COALESCE(MAX(number), 0) + 1 FROM orders WHERE day = $1 AND id <> $3) WHERE id = $3`,
        [day, at, order.id]
      );
      await q('UPDATE stock_moves SET day = $1, created_at = $2 WHERE order_id = $3', [day, at, order.id]);
    }
  };

  // Past days. The shelf quantities are put back afterwards, so today's stock is unchanged.
  const shelf = await q('SELECT id, qty FROM items');
  const baskets = [
    [['Masala Dosa', 2], ['Filter Coffee', 2]],
    [['Paneer Butter Masala', 1], ['Butter Naan', 4], ['Mineral water 1L', 2]],
    [['Chicken Biryani', 2], ['Cola can 300ml', 2]],
    [['Tandoori Chicken (half)', 1], ['Dal Makhani', 1], ['Butter Naan', 3]],
    [['Masala Chai', 3], ['Butter cookies 250g', 1]],
    [['Veg Biryani', 1], ['Gulab Jamun (2 pcs)', 2]],
    [['Mango pickle 400g', 1], ['Mixture namkeen (loose)', 0.5]],
  ];
  let n = 0;
  for (let ago = 6; ago >= 1; ago -= 1) {
    const day = addDays(today, -ago);
    for (let k = 0; k < 4 + (ago % 3); k += 1) {
      n += 1;
      const wanted = lines(baskets[(n * 3 + ago) % baskets.length]);
      if (!wanted.length) continue;
      const dineIn = n % 3 !== 0;
      const id = await round({ tableId: dineIn ? tables[n % tables.length] : null, guests: dineIn ? 2 : 0, lines: wanted });
      await cook(id, ['cooking', 'ready', 'done']);
      await pay(id, ['upi', 'cash', 'upi', 'card'][n % 4]);
      await backdate(id, day, `${day}T${13 + (k % 9)}:20:00+05:30`);
    }
  }
  for (const item of shelf) await q('UPDATE items SET qty = $1 WHERE id = $2', [item.qty, item.id]);

  // Right now: food waiting at one table, another still cooking, and a counter sale.
  const since = async (billId, minutes) => {
    await q('UPDATE bills SET created_at = now() - make_interval(mins => $1::int) WHERE id = $2', [minutes, billId]);
    await q(
      `UPDATE orders SET created_at = now() - make_interval(mins => $1::int),
         queued_at = CASE WHEN queued_at IS NOT NULL THEN now() - make_interval(mins => $1::int) END WHERE bill_id = $2`,
      [minutes, billId]
    );
  };
  const t2 = await round({ tableId: tables[1], guests: 2, lines: lines([['Masala Dosa', 2], ['Masala Chai', 2]]) });
  await cook(t2, ['cooking', 'ready']);
  await since(t2, 14);
  const t5 = await round({
    tableId: tables[4],
    guests: 4,
    lines: lines([['Paneer Butter Masala', 1], ['Butter Naan', 4], ['Chicken Biryani', 1], ['Mineral water 1L', 2]]),
  });
  await cook(t5, ['cooking']);
  await since(t5, 9);
  const sale = await round({ lines: lines([['Veg Biryani', 1], ['Cola can 300ml', 1]]) });
  await pay(sale, 'upi');
  await q(
    'UPDATE day_counters SET n = GREATEST(n, (SELECT COALESCE(MAX(number), 0) FROM orders WHERE day = $1)) WHERE day = $1',
    [today]
  );

  const party = async (ahead, time, name, phone, guests, status, wanted, advance) => {
    const booked = (await q('SELECT id, name, price FROM dishes WHERE active'))
      .filter((d) => wanted[d.name])
      .map((d) => ({ dishId: d.id, name: d.name, price: d.price, qty: wanted[d.name] }));
    if (!booked.length) return;
    const rate = (settings.sources.party?.charge ?? true) ? settings.taxRate : 0;
    const money = priceLines(booked.map((l) => ({ ...l, gstRate: rate, taxIncl: settings.taxIncluded })));
    const off = roundOff(money.total);
    const [row] = await q(
      `INSERT INTO party_orders (event_date, event_time, customer_name, customer_phone, guests, status, subtotal, tax,
                                 round_off, total, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'Sample cashier') RETURNING id`,
      [addDays(today, ahead), time, name, phone, guests, status, money.subtotal, money.tax, off, money.total + off]
    );
    for (const l of booked) {
      await q('INSERT INTO party_lines (party_id, dish_id, name, price, qty) VALUES ($1,$2,$3,$4,$5)', [
        row.id, l.dishId, l.name, l.price, l.qty,
      ]);
    }
    if (advance) {
      await q(`INSERT INTO payments (party_id, method, amount, day, taken_by) VALUES ($1,'upi',$2,$3,'Sample cashier')`, [
        row.id, advance * 100, today,
      ]);
    }
  };
  await party(2, '19:30', 'Kavya (sample)', '5000000003', 30, 'confirmed',
    { 'Chicken Biryani': 18, 'Veg Biryani': 12, 'Paneer Butter Masala': 10, 'Butter Naan': 60, 'Gulab Jamun (2 pcs)': 30 }, 5000);
  await party(9, '13:00', 'Rahul (sample)', '5000000004', 50, 'quote',
    { 'Veg Biryani': 30, 'Dal Makhani': 20, 'Butter Naan': 100 }, 0);
}

// True for a sample install from before the restaurant screens existed.
async function needsOutletSample(q) {
  const settings = await getSettings(q);
  if (settings.upiId !== 'demo@invalid') return false; // someone has made it their own
  const [{ n }] = await q('SELECT (SELECT COUNT(*) FROM dining_tables) + (SELECT COUNT(*) FROM bills) AS n');
  return Number(n) === 0;
}

module.exports = { seedOutlet, needsOutletSample };
