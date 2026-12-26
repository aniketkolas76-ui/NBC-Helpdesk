// Made-up sample data for the demo: two brands, stock, a week of sales and a live queue.
const { DEFAULTS, APP_SOURCES, saveSettings } = require('./settings');
const { createOrder, changeStatus, priceOrder } = require('./orders');
const { share } = require('./pricing');
const { todayIn, addDays } = require('./util');
const { seedOutlet } = require('./seed-outlet');

const SETTINGS = {
  ...DEFAULTS,
  businessName: 'Spice Route Kitchen',
  address: '12 Sample Street, Bengaluru',
  upiId: 'demo@invalid', // deliberately not a real UPI ID, so no one can pay a stranger
  taxRate: 5,
  onlineOrdering: true,
  sources: {
    ...DEFAULTS.sources,
    swiggy: { commission: 25, charge: false },
    zomato: { commission: 23, charge: false },
  },
};

// name, unit, on hand, alert at, rupees per unit, supplier index, expires in N days
const ITEMS = [
  ['Paneer', 'kg', 7, 3, 360, 0, 1],
  ['Chicken', 'kg', 12, 5, 240, 2, 2],
  ['Basmati rice', 'kg', 24, 10, 120, 1, null],
  ['Black dal', 'kg', 6, 2, 130, 1, null],
  ['Butter', 'kg', 3.5, 2, 520, 0, 20],
  ['Fresh cream', 'l', 1.5, 3, 280, 0, 4],
  ['Tomatoes', 'kg', 11, 5, 40, 1, 3],
  ['Onions', 'kg', 18, 8, 35, 1, null],
  ['Maida flour', 'kg', 15, 5, 45, 1, null],
  ['Eggs', 'pcs', 60, 30, 7, 2, 9],
  ['Cooking oil', 'l', 9, 5, 140, 1, null],
  ['Tortilla wraps', 'pcs', 16, 30, 12, 1, 6],
  ['Potatoes', 'kg', 9, 4, 30, 1, null],
  ['Milk', 'l', 8, 4, 60, 0, 1],
  ['Coffee powder', 'kg', 1.2, 0.5, 600, 1, null],
  ['Gulab jamun', 'pcs', 48, 20, 9, 0, 12],
  ['Spice mix', 'kg', 2.4, 1, 700, 1, null],
  ['Delivery boxes', 'pcs', 45, 100, 8, 1, null],
];

// brand, name, category, rupees, diet, emoji, recipe per plate (item: amount)
const DISHES = [
  [0, 'Paneer Butter Masala', 'Curries', 220, 'veg', '🍛', { Paneer: 0.15, Butter: 0.02, 'Fresh cream': 0.03, Tomatoes: 0.15, Onions: 0.08, 'Spice mix': 0.008, 'Delivery boxes': 1 }],
  [0, 'Dal Makhani', 'Curries', 180, 'veg', '🥘', { 'Black dal': 0.08, Butter: 0.025, 'Fresh cream': 0.03, Tomatoes: 0.08, 'Spice mix': 0.005, 'Delivery boxes': 1 }],
  [0, 'Egg Curry', 'Curries', 170, 'egg', '🍳', { Eggs: 3, Onions: 0.1, Tomatoes: 0.12, 'Cooking oil': 0.02, 'Spice mix': 0.008, 'Delivery boxes': 1 }],
  [0, 'Chicken Biryani', 'Biryani', 260, 'nonveg', '🍗', { Chicken: 0.22, 'Basmati rice': 0.15, Onions: 0.1, 'Cooking oil': 0.03, 'Spice mix': 0.012, 'Delivery boxes': 1 }],
  [0, 'Veg Biryani', 'Biryani', 190, 'veg', '🍚', { 'Basmati rice': 0.15, Onions: 0.08, Potatoes: 0.08, 'Cooking oil': 0.03, 'Spice mix': 0.01, 'Delivery boxes': 1 }],
  [0, 'Butter Naan', 'Breads', 45, 'veg', '🫓', { 'Maida flour': 0.1, Butter: 0.01 }],
  [0, 'Jeera Rice', 'Rice', 120, 'veg', '🍚', { 'Basmati rice': 0.14, 'Cooking oil': 0.015, 'Delivery boxes': 1 }],
  [0, 'Gulab Jamun (2 pcs)', 'Sweets', 60, 'veg', '🍮', { 'Gulab jamun': 2 }],
  [1, 'Paneer Tikka Wrap', 'Wraps', 150, 'veg', '🌯', { Paneer: 0.08, 'Tortilla wraps': 1, Onions: 0.04, 'Spice mix': 0.004 }],
  [1, 'Chicken Wrap', 'Wraps', 170, 'nonveg', '🌯', { Chicken: 0.1, 'Tortilla wraps': 1, Onions: 0.04, 'Spice mix': 0.004 }],
  [1, 'Masala Fries', 'Sides', 99, 'veg', '🍟', { Potatoes: 0.2, 'Cooking oil': 0.05, 'Spice mix': 0.003 }],
  [1, 'Cold Coffee', 'Drinks', 90, 'veg', '🥤', { Milk: 0.25, 'Coffee powder': 0.008 }],
];

const SUPPLIERS = ['Sharma Dairy', 'City Wholesale Mart', 'Fresh Poultry Co.'];
const CUSTOMERS = [
  ['5000000001', 'Priya', 'Flat 204, Sample Heights'],
  ['5000000002', 'Arjun', '7 Example Lane'],
];

async function seedDemo(db) {
  await saveSettings(db.query, SETTINGS);
  const today = todayIn(SETTINGS.timezone);

  // Same numbers on every run.
  let state = 42;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const pick = (list) => list[Math.floor(random() * list.length)];

  const supplierIds = [];
  for (const name of SUPPLIERS) {
    const [row] = await db.query('INSERT INTO suppliers (name) VALUES ($1) RETURNING id', [name]);
    supplierIds.push(row.id);
  }

  const itemIds = {};
  const itemCost = {};
  for (const [name, unit, qty, min, rupees, supplier, expiresIn] of ITEMS) {
    const [row] = await db.query(
      `INSERT INTO items (name, unit, qty, min_qty, cost, expiry, supplier_id, packing)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [name, unit, qty, min, rupees * 100, expiresIn === null ? null : addDays(today, expiresIn), supplierIds[supplier], name === 'Delivery boxes']
    );
    itemIds[name] = row.id;
    itemCost[name] = rupees * 100;
  }

  const brandIds = [];
  for (const [name, emoji] of [['Spice Route', '🍛'], ['Wrap Stop', '🌯']]) {
    const [row] = await db.query('INSERT INTO brands (name, emoji) VALUES ($1,$2) RETURNING id', [name, emoji]);
    brandIds.push(row.id);
  }

  const dishes = [];
  const recipes = new Map();
  for (const [brand, name, category, rupees, diet, emoji, recipe] of DISHES) {
    const [row] = await db.query(
      'INSERT INTO dishes (brand_id, name, category, price, diet, emoji) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id',
      [brandIds[brand], name, category, rupees * 100, diet, emoji]
    );
    let cost = 0;
    for (const [item, qty] of Object.entries(recipe)) {
      await db.query('INSERT INTO recipes (dish_id, item_id, qty) VALUES ($1,$2,$3)', [row.id, itemIds[item], qty]);
      cost += qty * itemCost[item];
    }
    dishes.push({ id: row.id, name, price: rupees * 100, cost: Math.round(cost) });
    recipes.set(row.id, recipe);
  }
  const dish = (name) => dishes.find((d) => d.name === name).id;

  for (const c of CUSTOMERS) await db.query('INSERT INTO customers (phone, name, address) VALUES ($1,$2,$3)', c);

  // The past six days of finished orders, inserted directly with old dates.
  for (let ago = 6; ago >= 1; ago -= 1) {
    const day = addDays(today, -ago);
    const count = 14 + Math.floor(random() * 12);
    for (let n = 1; n <= count; n += 1) {
      const source = pick(['walkin', 'phone', 'whatsapp', 'swiggy', 'swiggy', 'zomato', 'zomato', 'online']);
      const lines = Array.from({ length: 1 + Math.floor(random() * 3) }, () => ({
        dish: pick(dishes),
        qty: 1 + Math.floor(random() * 2),
      }));
      const amounts = lines.map((l) => l.dish.price * l.qty);
      const money = priceOrder(amounts.reduce((a, b) => a + b, 0), source, SETTINGS);
      const taxes = share(money.tax, amounts);
      const at = `${day}T${String(12 + Math.floor((n / count) * 10)).padStart(2, '0')}:15:00+05:30`;
      const customer = random() < 0.2 ? pick(CUSTOMERS) : ['', '', ''];
      const payment = APP_SOURCES.includes(source) ? 'app' : pick(['cash', 'upi', 'upi']);
      const [order] = await db.query(
        `INSERT INTO orders (number, day, source, status, customer_phone, customer_name, customer_address,
                             subtotal, tax, total, commission, payment, paid_at, paid_day, stock_used, created_at, queued_at)
         VALUES ($1,$2,$3,'done',$4,$5,$6,$7,$8,$9,$10,$11,$12,$2,TRUE,$12,$12) RETURNING id`,
        [n, day, source, ...customer, money.subtotal, money.tax, money.total, money.commission, payment, at]
      );
      for (const [i, l] of lines.entries()) {
        await db.query(
          `INSERT INTO order_lines (order_id, dish_id, name, price, qty, cost, gst_rate, tax, total)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [order.id, l.dish.id, l.dish.name, l.dish.price, l.qty, l.dish.cost,
            money.tax ? SETTINGS.taxRate : 0, taxes[i], amounts[i] + taxes[i]]
        );
        for (const [item, qty] of Object.entries(recipes.get(l.dish.id))) {
          await db.query(
            `INSERT INTO stock_moves (item_id, kind, qty, value, order_id, day, created_at) VALUES ($1,'use',$2,$3,$4,$5,$6)`,
            [itemIds[item], -qty * l.qty, Math.round(qty * l.qty * itemCost[item]), order.id, day, at]
          );
        }
      }
    }
  }

  await seedOutlet(db);

  // Today's queue goes through the real rules, then gets back-dated so timers look busy.
  const live = [
    { source: 'walkin', lines: [['Dal Makhani', 1], ['Butter Naan', 3]], steps: ['cooking', 'ready', 'done'], ago: 75, payment: 'cash' },
    { source: 'phone', lines: [['Chicken Biryani', 2]], steps: ['cooking', 'ready', 'done'], ago: 50, payment: 'upi', customer: CUSTOMERS[1] },
    { source: 'swiggy', lines: [['Paneer Tikka Wrap', 2], ['Cold Coffee', 2]], steps: ['cooking', 'ready'], ago: 18 },
    { source: 'zomato', lines: [['Chicken Biryani', 1], ['Gulab Jamun (2 pcs)', 1]], steps: ['cooking'], ago: 32 },
    { source: 'whatsapp', lines: [['Paneer Butter Masala', 1], ['Butter Naan', 4]], steps: ['cooking'], ago: 17, note: 'Less spicy please', customer: CUSTOMERS[0] },
    { source: 'swiggy', lines: [['Chicken Wrap', 1], ['Masala Fries', 1]], steps: [], ago: 3 },
    { source: 'online', lines: [['Veg Biryani', 2]], steps: [], ago: 2, status: 'pending', customer: CUSTOMERS[0] },
  ];
  for (const entry of live) {
    await db.tx(async (q) => {
      const [phone, name, address] = entry.customer || ['', '', ''];
      const order = await createOrder(q, SETTINGS, {
        source: entry.source,
        status: entry.status || 'new',
        lines: entry.lines.map(([dishName, qty]) => ({ dishId: dish(dishName), qty })),
        customerName: name,
        customerPhone: phone,
        customerAddress: address,
        note: entry.note || '',
        payment: entry.payment || null,
      });
      for (const step of entry.steps) await changeStatus(q, SETTINGS, order.id, step, null, 'owner');
      await q(
        `UPDATE orders SET created_at = now() - make_interval(mins => $1::int),
           queued_at = CASE WHEN queued_at IS NOT NULL THEN now() - make_interval(mins => $1::int) END
         WHERE id = $2`,
        [entry.ago, order.id]
      );
    });
  }

  const expenses = [
    [6, 'Rent', 9000, false], [5, 'Electricity', 2200, false], [3, 'Gas', 1150, true],
    [2, 'Salaries', 4000, false], [1, 'Packaging', 600, true], [0, 'Delivery', 180, true],
  ];
  for (const [ago, category, rupees, fromCash] of expenses) {
    await db.query('INSERT INTO expenses (day, category, amount, from_cash) VALUES ($1,$2,$3,$4)', [
      addDays(today, -ago), category, rupees * 100, fromCash,
    ]);
  }
  for (const [ago, item, qty, note] of [[4, 'Tomatoes', 1.5, 'Spoiled'], [2, 'Fresh cream', 0.5, 'Past date']]) {
    await db.query(`INSERT INTO stock_moves (item_id, kind, qty, value, note, day) VALUES ($1,'waste',$2,$3,$4,$5)`, [
      itemIds[item], -qty, Math.round(qty * itemCost[item]), note, addDays(today, -ago),
    ]);
  }
}

module.exports = { seedDemo };
