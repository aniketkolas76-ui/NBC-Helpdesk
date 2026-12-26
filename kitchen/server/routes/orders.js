// Home summary, orders, payments, bills and customer lookup.
const { HttpError, str, int, oneOf, phone, date, todayIn, addDays } = require('../util');
const { SOURCES, getSettings } = require('../settings');
const { createOrder, giveInvoiceNumber, rememberCustomer, changeStatus, withLines } = require('../orders');
const { upiFor } = require('../upi');

const OPEN = `('pending','new','cooking','ready')`;
const STAFF_SOURCES = ['walkin', 'phone', 'whatsapp', 'swiggy', 'zomato'];
const orderId = (req) => int(Number(req.params.id), 'Order', { min: 1 });

module.exports = ({ api, db, allow }) => {
  api.get('/orders', allow('owner', 'counter', 'kitchen', 'cashier'), async (req, res) => {
    const s = await getSettings(db.query);
    // The kitchen screen shows every ticket; the orders list is only the kitchen's own
    // delivery and walk-in orders (table bills and parties have their own screens).
    const kitchen = req.query.view === 'kitchen' || ['kitchen', 'cashier'].includes(req.user.role);
    const direct = 'bill_id IS NULL AND party_id IS NULL';
    let orders;
    if (req.query.view === 'day' && !kitchen) {
      const day = req.query.day ? date(req.query.day) : todayIn(s.timezone);
      orders = await db.query(`SELECT * FROM orders WHERE day = $1 AND ${direct} ORDER BY id DESC`, [day]);
    } else {
      // Oldest first: the order that has waited longest is at the top.
      // Counter staff also keep seeing finished orders until they are paid.
      const where = kitchen
        ? `status IN ('new','cooking','ready')`
        : `${direct} AND (status IN ${OPEN} OR (status = 'done' AND payment IS NULL))`;
      orders = await db.query(`SELECT * FROM orders WHERE ${where} ORDER BY id`);
    }
    const view = kitchen ? 'kitchen' : req.user.role;
    res.json({ now: new Date().toISOString(), today: todayIn(s.timezone), orders: await withLines(db.query, orders, view) });
  });

  api.post('/orders', allow('owner', 'counter'), async (req, res) => {
    const b = req.body;
    const input = {
      source: oneOf(b.source, 'order source', STAFF_SOURCES),
      status: 'new',
      lines: b.lines,
      customerName: str(b.customerName, 'Name', { max: 60 }),
      customerPhone: phone(b.phone),
      customerAddress: str(b.address, 'Address', { max: 250 }),
      note: str(b.note, 'Note', { max: 200 }),
      payment: b.payment ? oneOf(b.payment, 'payment type', ['cash', 'upi', 'card']) : null,
    };
    const s = await getSettings(db.query);
    const order = await db.tx(async (q) => {
      const created = await createOrder(q, s, input);
      await rememberCustomer(q, created);
      return created;
    });
    res.status(201).json({ id: order.id, number: order.number, total: order.total });
  });

  api.patch('/orders/:id/status', allow(), async (req, res) => {
    const s = await getSettings(db.query);
    const to = oneOf(req.body.status, 'status', ['new', 'cooking', 'ready', 'done', 'cancelled']);
    const from = str(req.body.from, 'Current status', { max: 12 });
    const order = await db.tx((q) => changeStatus(q, s, orderId(req), to, from, req.user.role));
    res.json({ ok: true, status: order.status });
  });

  api.patch('/orders/:id/pay', allow('owner', 'counter'), async (req, res) => {
    const s = await getSettings(db.query);
    const payment = req.body.payment ? oneOf(req.body.payment, 'payment type', ['cash', 'upi', 'card', 'app']) : null;
    const id = orderId(req);
    await db.tx(async (q) => {
      const [order] = await q(
        `UPDATE orders SET payment = $1,
           paid_at = CASE WHEN $2 THEN now() END,
           paid_day = $3
         WHERE id = $4 AND status <> 'cancelled' AND bill_id IS NULL AND party_id IS NULL RETURNING *`,
        [payment, Boolean(payment), payment ? todayIn(s.timezone) : null, id]
      );
      if (!order) throw new HttpError(409, 'This order cannot be marked as paid');
      if (payment && payment !== 'app') await giveInvoiceNumber(q, order);
    });
    res.json({ ok: true });
  });

  api.get('/orders/:id/bill', allow('owner', 'counter'), async (req, res) => {
    const s = await getSettings(db.query);
    const [row] = await db.query('SELECT * FROM orders WHERE id = $1 AND bill_id IS NULL AND party_id IS NULL', [orderId(req)]);
    if (!row) throw new HttpError(404, 'Order not found');
    const [order] = await withLines(db.query, [row], req.user.role);
    res.json({
      order,
      sourceName: SOURCES[row.source],
      business: {
        name: s.businessName,
        address: s.address,
        phone: s.phone,
        gstin: s.gstin,
        fssai: s.fssai,
        taxRate: s.taxRate,
        taxIncluded: s.taxIncluded,
        receiptWidth: s.receiptWidth,
      },
      upi: row.payment ? null : await upiFor(s, row),
    });
  });

  api.get('/customers/:phone', allow('owner', 'counter', 'cashier'), async (req, res) => {
    const number = phone(req.params.phone, { required: true });
    const [customer] = await db.query('SELECT name, address FROM customers WHERE phone = $1', [number]);
    if (!customer) return res.json(null);
    const where = `customer_phone = $1 AND status NOT IN ('pending','cancelled')`;
    const [{ n }] = await db.query(`SELECT COUNT(*) AS n FROM orders WHERE ${where}`, [number]);
    const [last] = await db.query(`SELECT * FROM orders WHERE ${where} ORDER BY id DESC LIMIT 1`, [number]);
    const [lastOrder] = last ? await withLines(db.query, [last], 'counter') : [null];
    res.json({ ...customer, orders: n, lastOrder });
  });

  api.get('/home', allow('owner', 'counter'), async (req, res) => {
    const s = await getSettings(db.query);
    const today = todayIn(s.timezone);
    const counted = `status NOT IN ('pending','cancelled')`;
    const [day] = await db.query(
      `SELECT COUNT(*) AS orders, COALESCE(SUM(total), 0) AS sales FROM orders WHERE day = $1 AND ${counted}`,
      [today]
    );
    const [{ returned }] = await db.query('SELECT COALESCE(SUM(amount), 0) AS returned FROM refunds WHERE day = $1', [today]);
    const [open] = await db.query(
      `SELECT COUNT(*) FILTER (WHERE status = 'pending') AS pending,
              COUNT(*) FILTER (WHERE status IN ('new','cooking')) AS cooking,
              COUNT(*) FILTER (WHERE status = 'ready') AS ready,
              COUNT(*) FILTER (WHERE status IN ('new','cooking') AND queued_at < now() - make_interval(mins => $1::int)) AS late
       FROM orders WHERE status IN ${OPEN}`,
      [s.lateRed]
    );
    const [unpaid] = await db.query(
      `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS total FROM orders
       WHERE status = 'done' AND payment IS NULL AND bill_id IS NULL AND party_id IS NULL`
    );
    const [tables] = await db.query(
      `SELECT (SELECT COUNT(*) FROM dining_tables WHERE active) AS total,
              (SELECT COUNT(*) FROM bills WHERE status = 'open' AND table_id IS NOT NULL) AS busy`
    );
    const parties = await db.query(
      `SELECT p.id, p.customer_name AS name, p.event_date AS "eventDate" FROM party_orders p
       WHERE p.status = 'confirmed' AND p.event_date BETWEEN $1 AND $2
         AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.party_id = p.id AND o.status <> 'cancelled')
       ORDER BY p.event_date, p.id LIMIT 5`,
      [today, addDays(today, 2)]
    );
    const low = await db.query(
      `SELECT name, qty, unit FROM items WHERE active AND (qty <= 0 OR qty <= min_qty AND min_qty > 0) ORDER BY qty / NULLIF(min_qty, 0) NULLS FIRST LIMIT 8`
    );
    const expiring = await db.query(
      'SELECT name, expiry FROM items WHERE active AND qty > 0 AND expiry <= $1 ORDER BY expiry LIMIT 8',
      [addDays(today, 3)]
    );
    const [{ dishes }] = await db.query('SELECT COUNT(*) AS dishes FROM dishes WHERE active');
    res.json({ today, orders: day.orders, sales: day.sales - returned, open, unpaid, tables, parties, low, expiring, dishes });
  });
};
