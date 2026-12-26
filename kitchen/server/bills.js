// The restaurant till: table bills and counter sales. Each round sent to the kitchen is an
// order, so the kitchen screen and stock work exactly as they do for delivery orders.
const { HttpError, bad, todayIn } = require('./util');
const { priceLines, roundOff, taxByRate, nextNumber } = require('./pricing');
const { loadLines, insertOrder, useStock, rememberCustomer } = require('./orders');

async function lockBill(q, id, { open = false } = {}) {
  const [bill] = await q('SELECT * FROM bills WHERE id = $1 FOR UPDATE', [id]);
  if (!bill) throw new HttpError(404, 'Bill not found');
  if (open && bill.status !== 'open') {
    throw new HttpError(409, bill.status === 'paid' ? 'This bill is already paid' : 'This bill was cancelled');
  }
  return bill;
}

const billLines = (q, billId) =>
  q(
    `SELECT l.*, o.status AS order_status, o.stock_used, o.number AS order_number
     FROM order_lines l JOIN orders o ON o.id = l.order_id
     WHERE o.bill_id = $1 AND o.status <> 'cancelled' ORDER BY l.id`,
    [billId]
  );

const asPriced = (l) => ({ price: l.price, qty: l.qty, gstRate: l.gst_rate, taxIncl: l.tax_incl });

function billTotals(lines, discount) {
  const priced = priceLines(lines.map(asPriced), discount);
  const off = roundOff(priced.total);
  return { ...priced, roundOff: off, payable: priced.total + off };
}

const discountOf = (bill) => ({ discountType: bill.discount_type, discountValue: bill.discount_value });

// The open bill to add to: the one named, the table's current one, or a new one.
async function openBill(q, settings, { billId, tableId, guests }, by) {
  if (billId) return { bill: await lockBill(q, billId, { open: true }) };
  const day = todayIn(settings.timezone);
  let table = null;
  if (tableId) {
    // Locking the table stops two waiters opening two bills for it.
    [table] = await q('SELECT * FROM dining_tables WHERE id = $1 AND active FOR UPDATE', [tableId]);
    if (!table) throw new HttpError(404, 'Table not found');
    const [current] = await q(`SELECT * FROM bills WHERE table_id = $1 AND status = 'open' FOR UPDATE`, [tableId]);
    if (current) return { bill: current };
  }
  const [bill] = await q(
    `INSERT INTO bills (kind, table_id, day, guests, opened_by) VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [table ? 'dinein' : 'takeaway', table?.id || null, day, guests || 0, by]
  );
  return { bill };
}

const tableName = async (q, bill) =>
  bill.table_id ? (await q('SELECT name FROM dining_tables WHERE id = $1', [bill.table_id]))[0].name : '';

// Food becomes a kitchen ticket. Packaged goods are handed over at once, so their stock
// comes off the shelf now.
async function addRound(q, settings, input, by) {
  const { bill } = await openBill(q, settings, input, by);
  const lines = await loadLines(q, settings, input.lines, { channel: 'restaurant', source: bill.kind, maxQty: 200 });
  const name = await tableName(q, bill);
  for (const [kind, status] of [['food', 'new'], ['packaged', 'done']]) {
    const group = lines.filter((l) => l.kind === kind);
    if (!group.length) continue;
    const money = priceLines(group);
    money.lines.forEach((priced, i) => Object.assign(group[i], priced));
    const order = await insertOrder(
      q,
      settings,
      {
        source: bill.kind,
        status,
        note: status === 'new' ? input.note : '',
        subtotal: money.subtotal,
        tax: money.tax,
        total: money.total,
        billId: bill.id,
        tableName: name,
      },
      group
    );
    if (status === 'done') {
      await useStock(q, order, todayIn(settings.timezone));
      await q('UPDATE orders SET stock_used = TRUE WHERE id = $1', [order.id]);
    }
  }
  return bill;
}

// Recalculates an open ticket after something was taken off it.
async function refreshOrder(q, orderId) {
  const lines = await q('SELECT * FROM order_lines WHERE order_id = $1 ORDER BY id', [orderId]);
  if (!lines.length) {
    await q(
      `UPDATE orders SET status = 'cancelled', stock_used = FALSE, subtotal = 0, tax = 0, total = 0 WHERE id = $1`,
      [orderId]
    );
    return;
  }
  const money = priceLines(lines.map(asPriced));
  for (const [i, line] of lines.entries()) {
    await q('UPDATE order_lines SET disc = 0, tax = $1, total = $2 WHERE id = $3', [
      money.lines[i].tax, money.lines[i].total, line.id,
    ]);
  }
  await q('UPDATE orders SET subtotal = $1, tax = $2, total = $3 WHERE id = $4', [
    money.subtotal, money.tax, money.total, orderId,
  ]);
}

// The ingredients of something taken off a bill were already deducted. Packaged goods go
// back on the shelf; food that reached the stove counts as waste.
async function settleStock(q, line, qty, day) {
  const recipe = await q('SELECT item_id, qty FROM recipes WHERE dish_id = $1 ORDER BY item_id', [line.dish_id]);
  for (const row of recipe) {
    const [move] = await q(
      `SELECT id, qty, value FROM stock_moves WHERE order_id = $1 AND item_id = $2 AND kind = 'use'`,
      [line.order_id, row.item_id]
    );
    if (!move || !(move.qty < 0)) continue;
    const take = Math.min(row.qty * qty, -move.qty);
    const value = Math.round((move.value * take) / -move.qty);
    if (-move.qty - take < 0.00005) await q('DELETE FROM stock_moves WHERE id = $1', [move.id]);
    else await q('UPDATE stock_moves SET qty = qty + $1, value = value - $2 WHERE id = $3', [take, value, move.id]);
    if (line.kind === 'packaged') {
      await q('UPDATE items SET qty = qty + $1 WHERE id = $2', [take, row.item_id]);
    } else {
      await q(
        `INSERT INTO stock_moves (item_id, kind, qty, value, order_id, note, day) VALUES ($1,'waste',$2,$3,$4,$5,$6)`,
        [row.item_id, -take, value, line.order_id, `Cancelled: ${line.name}`, day]
      );
    }
  }
}

// Takes `qty` of one line off an open bill. With no lines left the bill is closed as void.
async function cancelLine(q, settings, billId, lineId, qty, reason, by) {
  const bill = await lockBill(q, billId, { open: true });
  const lines = await billLines(q, bill.id);
  const line = lines.find((l) => l.id === lineId);
  if (!line) throw new HttpError(409, 'That item is no longer on the bill');
  await q('SELECT id FROM orders WHERE id = $1 FOR UPDATE', [line.order_id]);
  if (qty > line.qty + 1e-9) throw bad(`Only ${line.qty} on the bill`);
  const day = todayIn(settings.timezone);
  if (line.stock_used) await settleStock(q, line, qty, day);
  const left = Math.round((line.qty - qty) * 1000) / 1000;
  if (left <= 0) await q('DELETE FROM order_lines WHERE id = $1', [line.id]);
  else await q('UPDATE order_lines SET qty = $1 WHERE id = $2', [left, line.id]);
  await refreshOrder(q, line.order_id);
  await q(
    `INSERT INTO cancelled_items (bill_id, day, name, qty, amount, cooked, reason, by_name)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [bill.id, day, line.name, qty, Math.round(line.price * qty), line.stock_used && line.kind === 'food', reason, by]
  );
  if (lines.length === 1 && left <= 0) {
    await q(`UPDATE bills SET status = 'void', settled_by = $1 WHERE id = $2`, [by, bill.id]);
    return { voided: true };
  }
  return { voided: false };
}

async function voidBill(q, settings, billId, reason, by) {
  const bill = await lockBill(q, billId, { open: true });
  for (const line of await billLines(q, bill.id)) {
    await cancelLine(q, settings, bill.id, line.id, line.qty, reason, by);
  }
  await q(`UPDATE bills SET status = 'void', settled_by = $1 WHERE id = $2 AND status = 'open'`, [by, bill.id]);
}

// Takes payment, freezes the figures on every ticket and gives the invoice its number.
async function settleBill(q, settings, billId, { discount, payments, expectedTotal, customerName, customerPhone }, by) {
  const bill = await lockBill(q, billId, { open: true });
  const lines = await billLines(q, bill.id);
  if (!lines.length) throw bad('There is nothing on this bill');
  const money = billTotals(lines, discount);
  if (expectedTotal !== money.payable) {
    throw new HttpError(409, 'The bill has changed. Check the new total and take payment again.');
  }
  const paid = payments.reduce((n, p) => n + p.amount, 0);
  if (paid !== money.payable) throw bad('The payments do not add up to the bill total');
  const day = todayIn(settings.timezone);
  const byOrder = new Map();
  for (const [i, line] of lines.entries()) {
    const { disc, tax, total } = money.lines[i];
    await q('UPDATE order_lines SET disc = $1, tax = $2, total = $3 WHERE id = $4', [disc, tax, total, line.id]);
    const sum = byOrder.get(line.order_id) || { tax: 0, total: 0 };
    byOrder.set(line.order_id, { tax: sum.tax + tax, total: sum.total + total });
  }
  // The rounding goes on the last ticket, so ticket totals still add up to the bill.
  const last = Math.max(...byOrder.keys());
  for (const [orderId, sum] of byOrder) {
    await q('UPDATE orders SET tax = $1, total = $2 WHERE id = $3', [
      sum.tax, sum.total + (orderId === last ? money.roundOff : 0), orderId,
    ]);
  }
  const invoiceNo = await nextNumber(q, day);
  await q(
    `UPDATE bills SET status = 'paid', discount_type = $1, discount_value = $2, subtotal = $3, discount = $4, tax = $5,
       round_off = $6, total = $7, invoice_no = $8, paid_day = $9, paid_at = now(), settled_by = $10,
       customer_name = $11, customer_phone = $12
     WHERE id = $13`,
    [
      discount.discountType, discount.discountValue, money.subtotal, money.discount, money.tax,
      money.roundOff, money.payable, invoiceNo, day, by, customerName, customerPhone, bill.id,
    ]
  );
  for (const p of payments) {
    await q('INSERT INTO payments (bill_id, method, amount, day, taken_by) VALUES ($1,$2,$3,$4,$5)', [
      bill.id, p.method, p.amount, day, by,
    ]);
  }
  await rememberCustomer(q, { customer_name: customerName, customer_phone: customerPhone });
  return { invoiceNo, total: money.payable };
}

const refundedByLine = async (q, billId) =>
  new Map(
    (
      await q(
        `SELECT rl.line_id, SUM(rl.qty) AS qty, SUM(rl.amount) AS amount, SUM(rl.tax) AS tax
         FROM refund_lines rl JOIN refunds r ON r.id = rl.refund_id WHERE r.bill_id = $1 GROUP BY rl.line_id`,
        [billId]
      )
    ).map((r) => [r.line_id, r])
  );

// Gives money back on a paid bill as a numbered credit note.
async function refundBill(q, settings, billId, { lines: wanted, method, reason }, by) {
  const bill = await lockBill(q, billId);
  if (bill.status !== 'paid') throw bad('Only a paid bill can be refunded');
  const lines = await billLines(q, bill.id);
  const before = await refundedByLine(q, bill.id);
  const day = todayIn(settings.timezone);

  const picked = wanted.map(({ lineId, qty, restock }) => {
    const line = lines.find((l) => l.id === lineId);
    if (!line) throw bad('That item is not on this bill');
    const done = before.get(lineId) || { qty: 0, amount: 0, tax: 0 };
    const left = Math.round((line.qty - done.qty) * 1000) / 1000;
    if (qty > left + 1e-9) throw bad(`Only ${left} × ${line.name} can be returned`);
    const whole = Math.abs(qty - left) < 1e-9; // the rest of a line takes the rest of its money
    return {
      line,
      qty,
      restock: Boolean(restock) && line.kind === 'packaged',
      amount: whole ? line.total - done.amount : Math.round((line.total * qty) / line.qty),
      tax: whole ? line.tax - done.tax : Math.round((line.tax * qty) / line.qty),
    };
  });
  if (new Set(picked.map((p) => p.line.id)).size !== picked.length) throw bad('An item is listed twice');

  // Money goes back in whole rupees, and never more than was paid.
  const [{ given }] = await q('SELECT COALESCE(SUM(amount), 0) AS given FROM refunds WHERE bill_id = $1', [bill.id]);
  const exact = picked.reduce((n, p) => n + p.amount, 0);
  const all = lines.every((l) => {
    const now = picked.find((p) => p.line.id === l.id)?.qty || 0;
    return Math.abs(l.qty - (before.get(l.id)?.qty || 0) - now) < 1e-9;
  });
  const amount = all ? bill.total - given : Math.min(exact + roundOff(exact), bill.total - given);
  if (amount <= 0) throw bad('There is nothing to give back for these items');
  const tax = picked.reduce((n, p) => n + p.tax, 0);

  const creditNo = await nextNumber(q, day, 'CN');
  const [refund] = await q(
    `INSERT INTO refunds (bill_id, credit_no, day, amount, tax, method, reason, made_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [bill.id, creditNo, day, amount, tax, method, reason, by]
  );
  for (const p of picked) {
    await q('INSERT INTO refund_lines (refund_id, line_id, qty, amount, tax, restocked) VALUES ($1,$2,$3,$4,$5,$6)', [
      refund.id, p.line.id, p.qty, p.amount, p.tax, p.restock,
    ]);
    if (!p.restock) continue;
    const recipe = await q('SELECT r.item_id, r.qty, i.cost FROM recipes r JOIN items i ON i.id = r.item_id WHERE r.dish_id = $1', [
      p.line.dish_id,
    ]);
    for (const row of recipe) {
      const back = row.qty * p.qty;
      await q('UPDATE items SET qty = qty + $1 WHERE id = $2', [back, row.item_id]);
      await q(
        `INSERT INTO stock_moves (item_id, kind, qty, value, order_id, note, day) VALUES ($1,'return',$2,$3,$4,$5,$6)`,
        [row.item_id, back, Math.round(back * row.cost), p.line.order_id, creditNo, day]
      );
    }
  }
  await q('INSERT INTO payments (bill_id, method, amount, day, taken_by) VALUES ($1,$2,$3,$4,$5)', [
    bill.id, method, -amount, day, by,
  ]);
  return { creditNo, amount };
}

// Everything the screen and the printed invoice need. `discount` previews a change.
async function billView(q, id, discount) {
  const [bill] = await q(
    `SELECT b.*, t.name AS table_name FROM bills b LEFT JOIN dining_tables t ON t.id = b.table_id WHERE b.id = $1`,
    [id]
  );
  if (!bill) throw new HttpError(404, 'Bill not found');
  const rows = await billLines(q, bill.id);
  const paid = bill.status === 'paid';
  const preview = paid ? null : billTotals(rows, discount || discountOf(bill));
  const money = paid
    ? {
        subtotal: bill.subtotal,
        discount: bill.discount,
        tax: bill.tax,
        roundOff: bill.round_off,
        payable: bill.total,
      }
    : { subtotal: preview.subtotal, discount: preview.discount, tax: preview.tax, roundOff: preview.roundOff, payable: preview.payable };
  const figures = rows.map((l, i) => (paid ? { disc: l.disc, tax: l.tax, total: l.total } : preview.lines[i]));
  const refunded = await refundedByLine(q, bill.id);

  // On paper the same dish from two rounds is one line.
  const items = new Map();
  for (const l of rows) {
    const key = `${l.dish_id}:${l.price}`;
    const item = items.get(key) || { name: l.name, qty: 0, unit: l.unit, price: l.price, hsn: l.hsn, amount: 0 };
    item.qty = Math.round((item.qty + l.qty) * 1000) / 1000;
    item.amount += Math.round(l.price * l.qty);
    items.set(key, item);
  }

  return {
    id: bill.id,
    kind: bill.kind,
    status: bill.status,
    tableId: bill.table_id,
    tableName: bill.table_name || '',
    guests: bill.guests,
    day: bill.day,
    openedAt: bill.created_at,
    paidAt: bill.paid_at,
    invoiceNo: bill.invoice_no,
    customerName: bill.customer_name,
    customerPhone: bill.customer_phone,
    openedBy: bill.opened_by,
    discountType: discount?.discountType || bill.discount_type,
    discountValue: discount?.discountValue ?? bill.discount_value,
    ...money,
    taxes: taxByRate(rows.map((l, i) => ({ gstRate: l.gst_rate, ...figures[i] }))),
    taxIncluded: rows.length > 0 && rows.every((l) => l.tax_incl),
    items: [...items.values()],
    lines: rows.map((l, i) => ({
      id: l.id,
      name: l.name,
      qty: l.qty,
      unit: l.unit,
      kind: l.kind,
      price: l.price,
      orderId: l.order_id,
      orderNumber: l.order_number,
      status: l.order_status,
      total: figures[i].total,
      returned: refunded.get(l.id)?.qty || 0,
    })),
    payments: await q('SELECT method, amount, day FROM payments WHERE bill_id = $1 ORDER BY id', [bill.id]),
    refunds: await q(
      'SELECT credit_no AS "creditNo", amount, method, reason, day, made_by AS "by" FROM refunds WHERE bill_id = $1 ORDER BY id',
      [bill.id]
    ),
  };
}

module.exports = { lockBill, addRound, cancelLine, voidBill, settleBill, refundBill, billView };
