// The rules for an order: pricing, numbering, status changes and stock use.
const { HttpError, bad, int, todayIn } = require('./util');
const { APP_SOURCES } = require('./settings');

const NEXT = {
  pending: ['new', 'cancelled'],
  new: ['cooking', 'ready', 'cancelled'],
  cooking: ['ready', 'new', 'cancelled'],
  ready: ['done', 'cooking', 'cancelled'],
  done: ['ready'],
  cancelled: [],
};
const COOKED = ['cooking', 'ready', 'done']; // ingredients are used from "cooking" onwards

function priceOrder(subtotal, source, settings) {
  const rule = settings.sources[source] || { commission: 0, charge: true };
  const rate = rule.charge ? settings.taxRate : 0;
  let tax = 0;
  let total = subtotal;
  if (rate > 0) {
    if (settings.taxIncluded) {
      tax = subtotal - Math.round((subtotal * 100) / (100 + rate));
    } else {
      tax = Math.round((subtotal * rate) / 100);
      total = subtotal + tax;
    }
  }
  const commission = Math.round(((total - tax) * rule.commission) / 100);
  return { subtotal, tax, total, commission };
}

function parseLines(lines) {
  if (!Array.isArray(lines) || !lines.length) throw bad('Add at least one dish');
  if (lines.length > 50) throw bad('Too many lines in one order');
  const wanted = new Map();
  for (const line of lines) {
    const dishId = int(line?.dishId, 'Dish', { min: 1 });
    const qty = int(line?.qty, 'Quantity', { min: 1, max: 99 });
    wanted.set(dishId, (wanted.get(dishId) || 0) + qty);
  }
  return wanted;
}

// Prices always come from the database, never from the browser.
async function createOrder(q, settings, input) {
  const { source, status, customerName, customerPhone, customerAddress, note, payment, trackToken } = input;
  const wanted = parseLines(input.lines);
  const dishes = await q(
    `SELECT d.id, d.name, d.price, d.available, d.active AND b.active AS active,
            COALESCE((SELECT SUM(r.qty * i.cost) FROM recipes r JOIN items i ON i.id = r.item_id WHERE r.dish_id = d.id), 0) AS cost
     FROM dishes d JOIN brands b ON b.id = d.brand_id WHERE d.id = ANY($1)`,
    [[...wanted.keys()]]
  );
  let subtotal = 0;
  const lines = [];
  for (const [dishId, qty] of wanted) {
    const dish = dishes.find((d) => d.id === dishId);
    if (!dish || !dish.active) throw bad('A dish in this order is no longer on the menu');
    if (!dish.available) throw new HttpError(409, `${dish.name} is sold out`);
    subtotal += dish.price * qty;
    lines.push({ dishId, qty, name: dish.name, price: dish.price, cost: Math.round(dish.cost) });
  }
  const money = priceOrder(subtotal, source, settings);
  const day = todayIn(settings.timezone);
  const [{ n }] = await q(
    'INSERT INTO day_counters (day, n) VALUES ($1, 1) ON CONFLICT (day) DO UPDATE SET n = day_counters.n + 1 RETURNING n',
    [day]
  );
  const paid = APP_SOURCES.includes(source) ? 'app' : payment || null;
  const [order] = await q(
    `INSERT INTO orders (number, day, source, status, customer_name, customer_phone, customer_address, note,
                         subtotal, tax, total, commission, payment, paid_at, paid_day, track_token, queued_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
             CASE WHEN $14 THEN now() END, $15, $16, CASE WHEN $17 THEN now() END)
     RETURNING *`,
    [
      n, day, source, status, customerName, customerPhone, customerAddress, note,
      money.subtotal, money.tax, money.total, money.commission, paid,
      Boolean(paid), paid ? day : null, trackToken || null, status === 'new',
    ]
  );
  for (const l of lines) {
    await q('INSERT INTO order_lines (order_id, dish_id, name, price, qty, cost) VALUES ($1,$2,$3,$4,$5,$6)', [
      order.id, l.dishId, l.name, l.price, l.qty, l.cost,
    ]);
  }
  return order;
}

async function rememberCustomer(q, order) {
  if (!order.customer_phone) return;
  await q(
    `INSERT INTO customers (phone, name, address) VALUES ($1, $2, $3)
     ON CONFLICT (phone) DO UPDATE SET
       name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE customers.name END,
       address = CASE WHEN EXCLUDED.address <> '' THEN EXCLUDED.address ELSE customers.address END`,
    [order.customer_phone, order.customer_name, order.customer_address]
  );
}

async function useStock(q, order, day) {
  const needs = await q(
    `SELECT r.item_id, SUM(r.qty * l.qty) AS qty, i.cost
     FROM order_lines l JOIN recipes r ON r.dish_id = l.dish_id JOIN items i ON i.id = r.item_id
     WHERE l.order_id = $1 GROUP BY r.item_id, i.cost ORDER BY r.item_id`,
    [order.id]
  );
  for (const need of needs) {
    await q('UPDATE items SET qty = qty - $1 WHERE id = $2', [need.qty, need.item_id]);
    await q(
      `INSERT INTO stock_moves (item_id, kind, qty, value, order_id, day) VALUES ($1, 'use', $2, $3, $4, $5)`,
      [need.item_id, -need.qty, Math.round(need.qty * need.cost), order.id, day]
    );
  }
}

// Undo: put back exactly what was taken, even if the recipe changed since.
async function restoreStock(q, order) {
  const moves = await q(`SELECT item_id, qty FROM stock_moves WHERE order_id = $1 AND kind = 'use' ORDER BY item_id`, [order.id]);
  for (const move of moves) {
    await q('UPDATE items SET qty = qty - $1 WHERE id = $2', [move.qty, move.item_id]);
  }
  await q(`DELETE FROM stock_moves WHERE order_id = $1 AND kind = 'use'`, [order.id]);
}

// `from` is the status the screen was showing; if another device got there first we refuse.
async function changeStatus(q, settings, id, to, from, role) {
  const [order] = await q('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
  if (!order) throw new HttpError(404, 'Order not found');
  if (from && order.status !== from) throw new HttpError(409, 'Someone else already updated this order');
  if (!NEXT[order.status].includes(to)) throw new HttpError(409, `This order is already ${order.status}`);
  if (role === 'kitchen' && (order.status === 'pending' || to === 'cancelled')) {
    throw new HttpError(403, 'Ask the counter to do this');
  }

  let stockUsed = order.stock_used;
  if (COOKED.includes(to) && !stockUsed) {
    await useStock(q, order, todayIn(settings.timezone));
    stockUsed = true;
  } else if (to === 'new' && stockUsed) {
    await restoreStock(q, order);
    stockUsed = false;
  }
  if (order.status === 'pending' && to === 'new') await rememberCustomer(q, order);

  const [updated] = await q(
    `UPDATE orders SET status = $1, stock_used = $2,
       queued_at = COALESCE(queued_at, CASE WHEN $3 THEN now() END)
     WHERE id = $4 RETURNING *`,
    [to, stockUsed, to === 'new', id]
  );
  return updated;
}

// The kitchen sees what to cook, not who ordered or what they paid.
function orderView(order, lines, role) {
  const view = {
    id: order.id,
    number: order.number,
    day: order.day,
    source: order.source,
    status: order.status,
    note: order.note,
    createdAt: order.created_at,
    queuedAt: order.queued_at,
    lines: lines.map((l) => ({ dishId: l.dish_id, name: l.name, qty: l.qty })),
  };
  if (role === 'kitchen') return view;
  return {
    ...view,
    customerName: order.customer_name,
    customerPhone: order.customer_phone,
    customerAddress: order.customer_address,
    subtotal: order.subtotal,
    tax: order.tax,
    total: order.total,
    commission: role === 'owner' ? order.commission : undefined,
    payment: order.payment,
    lines: lines.map((l) => ({ dishId: l.dish_id, name: l.name, qty: l.qty, price: l.price })),
  };
}

async function withLines(q, orders, role) {
  if (!orders.length) return [];
  const lines = await q('SELECT * FROM order_lines WHERE order_id = ANY($1) ORDER BY id', [orders.map((o) => o.id)]);
  return orders.map((o) => orderView(o, lines.filter((l) => l.order_id === o.id), role));
}

module.exports = { priceOrder, createOrder, rememberCustomer, changeStatus, withLines };
