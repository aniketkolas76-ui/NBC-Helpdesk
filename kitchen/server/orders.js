// The rules for an order (a kitchen ticket): pricing, numbering, status changes and stock use.
const { HttpError, bad, int, num, todayIn } = require('./util');
const { APP_SOURCES } = require('./settings');
const { share, nextNumber } = require('./pricing');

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

function parseLines(lines, { maxQty }) {
  if (!Array.isArray(lines) || !lines.length) throw bad('Add at least one dish');
  if (lines.length > 80) throw bad('Too many lines in one order');
  const wanted = new Map();
  for (const line of lines) {
    const dishId = int(line?.dishId, 'Dish', { min: 1 });
    const qty = num(line.qty, 'Quantity', { min: 0.001, max: maxQty });
    const before = wanted.get(dishId);
    wanted.set(dishId, { ...line, qty: Math.round(((before?.qty || 0) + qty) * 1000) / 1000 });
  }
  return wanted;
}

// Who can sell what: delivery and online orders take food from delivery brands, the
// restaurant takes its own brands plus packaged goods, party quotes take any food.
const SELLS = {
  delivery: (d) => d.kind === 'food' && d.in_delivery,
  restaurant: (d) => d.kind === 'packaged' || d.in_restaurant,
  party: (d) => d.kind === 'food',
};

// Turns what the browser asked for into priced lines. Prices come from the database;
// only a party quote may set its own price per plate.
async function loadLines(q, settings, raw, { channel, source, maxQty = 99 }) {
  const wanted = parseLines(raw, { maxQty });
  const dishes = await q(
    `SELECT d.id, d.name, d.kind, d.unit, d.hsn, d.gst_rate, d.price, d.outlet_price, d.available,
            d.active AND COALESCE(b.active, TRUE) AS active,
            COALESCE(b.in_delivery, FALSE) AS in_delivery, COALESCE(b.in_restaurant, TRUE) AS in_restaurant,
            COALESCE((SELECT SUM(r.qty * i.cost) FROM recipes r JOIN items i ON i.id = r.item_id
                      WHERE r.dish_id = d.id AND ($2::boolean OR NOT i.packing)), 0) AS cost
     FROM dishes d LEFT JOIN brands b ON b.id = d.brand_id WHERE d.id = ANY($1)`,
    [[...wanted.keys()], source !== 'dinein']
  );
  const foodRate = (settings.sources[source]?.charge ?? true) ? settings.taxRate : 0;
  return [...wanted].map(([dishId, ask]) => {
    const dish = dishes.find((d) => d.id === dishId);
    if (!dish || !dish.active || !SELLS[channel](dish)) throw bad('A dish in this order is no longer on the menu');
    if (!dish.available && channel !== 'party') throw new HttpError(409, `${dish.name} is sold out`);
    if (dish.unit !== 'kg' && !Number.isInteger(ask.qty)) throw bad(`${dish.name} is sold in whole numbers`);
    const packaged = dish.kind === 'packaged';
    let price = channel === 'restaurant' ? (dish.outlet_price ?? dish.price) : dish.price;
    if (channel === 'party' && ask.price !== undefined) price = int(ask.price, 'Price', { max: 1e7 });
    return {
      dishId,
      qty: ask.qty,
      name: dish.name,
      price,
      cost: Math.round(dish.cost),
      kind: dish.kind,
      unit: dish.unit,
      hsn: dish.hsn,
      gstRate: packaged ? dish.gst_rate : foodRate,
      taxIncl: packaged ? true : settings.taxIncluded,
    };
  });
}

// Order numbers restart at 1 each day. `lines` carry their own disc, tax and total.
async function insertOrder(q, settings, head, lines) {
  const day = todayIn(settings.timezone);
  const [{ n }] = await q(
    'INSERT INTO day_counters (day, n) VALUES ($1, 1) ON CONFLICT (day) DO UPDATE SET n = day_counters.n + 1 RETURNING n',
    [day]
  );
  const [order] = await q(
    `INSERT INTO orders (number, day, source, status, customer_name, customer_phone, customer_address, note,
                         subtotal, tax, total, commission, payment, paid_at, paid_day, track_token, queued_at,
                         bill_id, party_id, table_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,
             CASE WHEN $14 THEN now() END, $15, $16, CASE WHEN $17 THEN now() END, $18, $19, $20)
     RETURNING *`,
    [
      n, day, head.source, head.status, head.customerName || '', head.customerPhone || '',
      head.customerAddress || '', head.note || '', head.subtotal, head.tax, head.total, head.commission || 0,
      head.payment || null, Boolean(head.payment), head.payment ? day : null, head.trackToken || null,
      head.status === 'new', head.billId || null, head.partyId || null, head.tableName || '',
    ]
  );
  for (const l of lines) {
    await q(
      `INSERT INTO order_lines (order_id, dish_id, name, price, qty, cost, kind, unit, hsn, gst_rate, tax_incl, disc, tax, total)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [order.id, l.dishId, l.name, l.price, l.qty, l.cost, l.kind, l.unit, l.hsn, l.gstRate, l.taxIncl, l.disc, l.tax, l.total]
    );
  }
  return order;
}

// A direct kitchen order: walk-in, phone, WhatsApp, a delivery app or the online page.
async function createOrder(q, settings, input) {
  const { source, status, customerName, customerPhone, customerAddress, note, payment, trackToken } = input;
  const lines = await loadLines(q, settings, input.lines, { channel: 'delivery', source });
  const amounts = lines.map((l) => l.price * l.qty);
  const money = priceOrder(amounts.reduce((a, b) => a + b, 0), source, settings);
  const taxes = share(money.tax, amounts);
  lines.forEach((l, i) => {
    l.gstRate = money.tax ? l.gstRate : 0;
    l.disc = 0;
    l.tax = taxes[i];
    l.total = settings.taxIncluded ? amounts[i] : amounts[i] + taxes[i];
  });
  const paid = APP_SOURCES.includes(source) ? 'app' : payment || null;
  const order = await insertOrder(
    q,
    settings,
    { source, status, customerName, customerPhone, customerAddress, note, trackToken, payment: paid, ...money },
    lines
  );
  if (paid && paid !== 'app') await giveInvoiceNumber(q, order);
  return order;
}

// Direct orders get a GST invoice number the first time they are paid. Delivery apps
// issue their own invoices.
async function giveInvoiceNumber(q, order) {
  if (order.invoice_no || order.bill_id || order.party_id) return order.invoice_no;
  order.invoice_no = await nextNumber(q, order.paid_day);
  await q('UPDATE orders SET invoice_no = $1 WHERE id = $2', [order.invoice_no, order.id]);
  return order.invoice_no;
}

async function rememberCustomer(q, order) {
  if (!order.customer_phone) return;
  await q(
    `INSERT INTO customers (phone, name, address) VALUES ($1, $2, $3)
     ON CONFLICT (phone) DO UPDATE SET
       name = CASE WHEN EXCLUDED.name <> '' THEN EXCLUDED.name ELSE customers.name END,
       address = CASE WHEN EXCLUDED.address <> '' THEN EXCLUDED.address ELSE customers.address END`,
    [order.customer_phone, order.customer_name || '', order.customer_address || '']
  );
}

async function useStock(q, order, day) {
  const needs = await q(
    `SELECT r.item_id, SUM(r.qty * l.qty) AS qty, i.cost
     FROM order_lines l JOIN recipes r ON r.dish_id = l.dish_id JOIN items i ON i.id = r.item_id
     WHERE l.order_id = $1 AND ($2::boolean OR NOT i.packing)
     GROUP BY r.item_id, i.cost ORDER BY r.item_id`,
    // Food served at a table is not packed.
    [order.id, order.source !== 'dinein']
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
  if (role === 'waiter' && !(order.bill_id && order.status === 'ready' && to === 'done')) {
    throw new HttpError(403, 'Your role cannot do this');
  }
  if (role === 'cashier' && !order.bill_id && !order.party_id) throw new HttpError(403, 'Your role cannot do this');
  // Money and stock for these are handled where they were booked.
  if (to === 'cancelled' && order.bill_id) throw new HttpError(409, 'Cancel items from the table bill instead');
  if (to === 'cancelled' && order.party_id) throw new HttpError(409, 'Cancel this from the party booking instead');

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
  const plain = (l) => ({ id: l.id, dishId: l.dish_id, name: l.name, qty: l.qty, unit: l.unit });
  const view = {
    id: order.id,
    number: order.number,
    day: order.day,
    source: order.source,
    status: order.status,
    note: order.note,
    tableName: order.table_name,
    billId: order.bill_id,
    partyId: order.party_id,
    createdAt: order.created_at,
    queuedAt: order.queued_at,
    lines: lines.map(plain),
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
    invoiceNo: order.invoice_no,
    lines: lines.map((l) => ({ ...plain(l), price: l.price, hsn: l.hsn, gstRate: l.gst_rate })),
  };
}

async function withLines(q, orders, role) {
  if (!orders.length) return [];
  const lines = await q('SELECT * FROM order_lines WHERE order_id = ANY($1) ORDER BY id', [orders.map((o) => o.id)]);
  return orders.map((o) => orderView(o, lines.filter((l) => l.order_id === o.id), role));
}

module.exports = {
  priceOrder,
  loadLines,
  insertOrder,
  createOrder,
  giveInvoiceNumber,
  rememberCustomer,
  useStock,
  restoreStock,
  changeStatus,
  withLines,
};
