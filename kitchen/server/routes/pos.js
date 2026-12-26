// Restaurant billing: the floor, the till catalog, bills and tables.
const { HttpError, bad, str, num, int, oneOf, phone, date, todayIn } = require('../util');
const { getSettings } = require('../settings');
const { addRound, cancelLine, voidBill, settleBill, refundBill, billView, lockBill } = require('../bills');
const { upiFor } = require('../upi');

const TILL = ['owner', 'cashier', 'waiter'];
const MONEY = ['owner', 'cashier'];
const METHODS = ['cash', 'upi', 'card'];
const idOf = (value, label = 'Id') => int(Number(value), label, { min: 1 });

function parseDiscount(type, value) {
  const discountType = oneOf(type || 'amount', 'discount type', ['amount', 'percent']);
  const discountValue = num(Number(value || 0), 'Discount', { max: discountType === 'percent' ? 100 : 1e9 });
  return {
    discountType,
    discountValue: discountType === 'amount' ? Math.round(discountValue) : Math.round(discountValue * 100) / 100,
  };
}

function parseTable(body) {
  return [
    str(body.name, 'Table name', { max: 20, required: true }),
    str(body.area, 'Area', { max: 30 }),
    int(body.seats ?? 4, 'Seats', { min: 1, max: 50 }),
  ];
}

module.exports = ({ api, db, allow }) => {
  const business = (s) => ({
    name: s.businessName,
    address: s.address,
    phone: s.phone,
    gstin: s.gstin,
    fssai: s.fssai,
    receiptWidth: s.receiptWidth,
  });

  api.get('/pos/catalog', allow(...TILL), async (req, res) => {
    const brands = await db.query('SELECT id, name, emoji FROM brands WHERE active AND in_restaurant ORDER BY id');
    const items = await db.query(
      `SELECT d.id, d.name, d.kind, d.category, COALESCE(d.outlet_price, d.price) AS price, d.unit, d.barcode,
              d.diet, d.emoji, d.available, d.brand_id AS "brandId", i.qty AS stock
       FROM dishes d LEFT JOIN brands b ON b.id = d.brand_id LEFT JOIN items i ON i.id = d.item_id
       WHERE d.active AND (d.kind = 'packaged' OR b.active AND b.in_restaurant)
       ORDER BY d.kind, d.category, d.name`
    );
    res.json({ brands, items });
  });

  api.get('/pos/floor', allow(...TILL), async (req, res) => {
    const s = await getSettings(db.query);
    const tables = await db.query('SELECT id, name, area, seats FROM dining_tables WHERE active ORDER BY area, id');
    const bills = await db.query(
      `SELECT b.id, b.kind, b.table_id AS "tableId", b.guests, b.created_at AS "since", b.customer_name AS "customerName",
              COALESCE(SUM(o.total) FILTER (WHERE o.status <> 'cancelled'), 0) AS total,
              COUNT(*) FILTER (WHERE o.status = 'ready') AS ready,
              COUNT(*) FILTER (WHERE o.status IN ('new','cooking')) AS cooking,
              MIN(o.number) AS number
       FROM bills b LEFT JOIN orders o ON o.bill_id = b.id
       WHERE b.status = 'open' GROUP BY b.id ORDER BY b.id`
    );
    res.json({
      now: new Date().toISOString(),
      today: todayIn(s.timezone),
      tables: tables.map((t) => ({ ...t, bill: bills.find((b) => b.tableId === t.id) || null })),
      // Counter sales saved to be paid later.
      counter: bills.filter((b) => !b.tableId),
    });
  });

  // A round: new items for a table, an open bill or a fresh counter sale.
  api.post('/pos/rounds', allow(...TILL), async (req, res) => {
    const b = req.body;
    const input = {
      billId: b.billId ? idOf(b.billId, 'Bill') : null,
      tableId: b.tableId ? idOf(b.tableId, 'Table') : null,
      guests: b.guests ? int(b.guests, 'Guests', { min: 0, max: 200 }) : 0,
      note: str(b.note, 'Note', { max: 200 }),
      lines: b.lines,
    };
    const s = await getSettings(db.query);
    const bill = await db.tx((q) => addRound(q, s, input, req.user.name));
    res.status(201).json({ billId: bill.id });
  });

  api.get('/bills', allow(...MONEY), async (req, res) => {
    const s = await getSettings(db.query);
    const day = req.query.day ? date(req.query.day) : todayIn(s.timezone);
    const bills = await db.query(
      `SELECT b.id, b.invoice_no AS "invoiceNo", b.kind, t.name AS "tableName", b.total, b.paid_at AS "paidAt",
              b.customer_name AS "customerName",
              (SELECT string_agg(DISTINCT p.method, ' + ') FROM payments p WHERE p.bill_id = b.id AND p.amount > 0) AS methods,
              COALESCE((SELECT SUM(r.amount) FROM refunds r WHERE r.bill_id = b.id), 0) AS refunded
       FROM bills b LEFT JOIN dining_tables t ON t.id = b.table_id
       WHERE b.status = 'paid' AND b.paid_day = $1 ORDER BY b.paid_at DESC, b.id DESC`,
      [day]
    );
    res.json({ day, today: todayIn(s.timezone), bills });
  });

  api.get('/bills/:id', allow(...TILL), async (req, res) => {
    const id = idOf(req.params.id, 'Bill');
    const trying = req.user.role !== 'waiter' && req.query.discountType !== undefined;
    const discount = trying ? parseDiscount(req.query.discountType, req.query.discountValue) : null;
    const s = await getSettings(db.query);
    const view = await billView(db.query, id, discount);
    const due = view.status === 'open' ? view.payable : 0;
    // When paying partly in cash, the code asks for the rest only.
    const part = req.query.upiAmount ? int(Number(req.query.upiAmount), 'UPI amount', { min: 1 }) : due;
    res.json({
      ...view,
      business: business(s),
      upi: due > 0 ? await upiFor(s, { total: Math.min(part, due), note: `Bill ${view.id}` }) : null,
    });
  });

  api.patch('/bills/:id', allow(...TILL), async (req, res) => {
    const id = idOf(req.params.id, 'Bill');
    const b = req.body;
    await db.tx(async (q) => {
      await lockBill(q, id, { open: true });
      if (b.guests !== undefined) {
        await q('UPDATE bills SET guests = $1 WHERE id = $2', [int(b.guests, 'Guests', { max: 200 }), id]);
      }
      if (b.tableId !== undefined) {
        const tableId = idOf(b.tableId, 'Table');
        const [table] = await q('SELECT name FROM dining_tables WHERE id = $1 AND active FOR UPDATE', [tableId]);
        if (!table) throw new HttpError(404, 'Table not found');
        const [busy] = await q(`SELECT id FROM bills WHERE table_id = $1 AND status = 'open' AND id <> $2`, [tableId, id]);
        if (busy) throw new HttpError(409, `Table ${table.name} is already in use`);
        await q(`UPDATE bills SET table_id = $1, kind = 'dinein' WHERE id = $2`, [tableId, id]);
        await q(`UPDATE orders SET table_name = $1, source = 'dinein' WHERE bill_id = $2`, [table.name, id]);
      }
    });
    res.json({ ok: true });
  });

  api.post('/bills/:id/cancel', allow(...MONEY), async (req, res) => {
    const id = idOf(req.params.id, 'Bill');
    const reason = str(req.body.reason, 'Reason', { max: 120 });
    const s = await getSettings(db.query);
    if (req.body.lineId === undefined) {
      await db.tx((q) => voidBill(q, s, id, reason, req.user.name));
      return res.json({ voided: true });
    }
    const lineId = idOf(req.body.lineId, 'Item');
    const qty = num(req.body.qty, 'Quantity', { min: 0.001, max: 1000 });
    res.json(await db.tx((q) => cancelLine(q, s, id, lineId, qty, reason, req.user.name)));
  });

  api.post('/bills/:id/settle', allow(...MONEY), async (req, res) => {
    const id = idOf(req.params.id, 'Bill');
    const b = req.body;
    if (!Array.isArray(b.payments) || b.payments.length > 4) throw bad('Choose how the bill was paid');
    const input = {
      discount: parseDiscount(b.discountType, b.discountValue),
      payments: b.payments.map((p) => ({
        method: oneOf(p?.method, 'payment type', METHODS),
        amount: int(p.amount, 'Amount paid', { min: 1, max: 1e9 }),
      })),
      expectedTotal: int(b.expectedTotal, 'Total', { max: 1e9 }),
      customerName: str(b.customerName, 'Name', { max: 60 }),
      customerPhone: phone(b.customerPhone),
    };
    const s = await getSettings(db.query);
    res.json(await db.tx((q) => settleBill(q, s, id, input, req.user.name)));
  });

  api.post('/bills/:id/refund', allow(...MONEY), async (req, res) => {
    const id = idOf(req.params.id, 'Bill');
    const b = req.body;
    if (!Array.isArray(b.lines) || !b.lines.length || b.lines.length > 80) throw bad('Choose what is being returned');
    const input = {
      lines: b.lines.map((l) => ({
        lineId: idOf(l?.lineId, 'Item'),
        qty: num(l.qty, 'Quantity', { min: 0.001, max: 1000 }),
        restock: Boolean(l.restock),
      })),
      method: oneOf(b.method, 'refund type', METHODS),
      reason: str(b.reason, 'Reason', { max: 120 }),
    };
    const s = await getSettings(db.query);
    res.json(await db.tx((q) => refundBill(q, s, id, input, req.user.name)));
  });

  api.post('/tables', allow(...MONEY), async (req, res) => {
    const [row] = await db.query(
      'INSERT INTO dining_tables (name, area, seats) VALUES ($1, $2, $3) RETURNING id',
      parseTable(req.body)
    );
    res.status(201).json(row);
  });

  api.put('/tables/:id', allow(...MONEY), async (req, res) => {
    const id = idOf(req.params.id, 'Table');
    const values = parseTable(req.body);
    const active = req.body.active !== false;
    await db.tx(async (q) => {
      const [table] = await q('SELECT id FROM dining_tables WHERE id = $1 FOR UPDATE', [id]);
      if (!table) throw new HttpError(404, 'Table not found');
      if (!active && (await q(`SELECT 1 FROM bills WHERE table_id = $1 AND status = 'open'`, [id])).length) {
        throw bad('This table has an open bill');
      }
      await q('UPDATE dining_tables SET name = $1, area = $2, seats = $3, active = $4 WHERE id = $5', [...values, active, id]);
    });
    res.json({ ok: true });
  });
};
