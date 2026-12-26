// Expenses, day close, reports and CSV export.
const { HttpError, bad, str, int, oneOf, date, todayIn, addDays, toCsv } = require('../util');
const { SOURCES, getSettings } = require('../settings');
const { withLines } = require('../orders');

const CATEGORIES = ['Gas', 'Rent', 'Salaries', 'Electricity', 'Packaging', 'Delivery', 'Repairs', 'Other'];
const SOLD = `status NOT IN ('pending','cancelled')`;

module.exports = ({ api, db, allow }) => {
  const today = async () => todayIn((await getSettings(db.query)).timezone);

  async function range(req) {
    const now = await today();
    const to = req.query.to ? date(req.query.to, 'End date') : now;
    const from = req.query.from ? date(req.query.from, 'Start date') : to;
    if (from > to) throw bad('Start date is after end date');
    if (addDays(from, 366) < to) throw bad('Choose a year or less');
    return { from, to };
  }

  async function cashFor(q, day) {
    const [{ kitchen }] = await q(
      `SELECT COALESCE(SUM(total), 0) AS kitchen FROM orders
       WHERE paid_day = $1 AND payment = 'cash' AND status <> 'cancelled' AND bill_id IS NULL AND party_id IS NULL`,
      [day]
    );
    // Table bills, counter sales and party money, less anything refunded in cash.
    const [till] = await q(
      `SELECT COALESCE(SUM(amount) FILTER (WHERE bill_id IS NOT NULL), 0) AS restaurant,
              COALESCE(SUM(amount) FILTER (WHERE party_id IS NOT NULL), 0) AS party
       FROM payments WHERE day = $1 AND method = 'cash'`,
      [day]
    );
    const [{ spent }] = await q('SELECT COALESCE(SUM(amount), 0) AS spent FROM expenses WHERE day = $1 AND from_cash', [day]);
    const [{ bought }] = await q(
      'SELECT COALESCE(SUM(value), 0) AS bought FROM stock_moves WHERE day = $1 AND from_cash',
      [day]
    );
    return {
      cashSales: kitchen + till.restaurant + till.party,
      cashOut: spent + bought,
      cashFrom: { kitchen, restaurant: till.restaurant, party: till.party },
    };
  }

  api.get('/expenses', allow('owner', 'counter', 'cashier'), async (req, res) => {
    // The counter only sees today's entries.
    const now = await today();
    const { from, to } = req.user.role === 'owner' ? await range(req) : { from: now, to: now };
    const rows = await db.query(
      `SELECT id, day, category, amount, from_cash AS "fromCash", note FROM expenses
       WHERE day BETWEEN $1 AND $2 ORDER BY day DESC, id DESC`,
      [from, to]
    );
    res.json({ categories: CATEGORIES, expenses: rows });
  });

  api.post('/expenses', allow('owner', 'counter', 'cashier'), async (req, res) => {
    const now = await today();
    const day = req.user.role === 'owner' && req.body.day ? date(req.body.day) : now;
    await db.query('INSERT INTO expenses (day, category, amount, from_cash, note) VALUES ($1,$2,$3,$4,$5)', [
      day,
      oneOf(req.body.category, 'category', CATEGORIES),
      int(req.body.amount, 'Amount', { min: 1, max: 1e9 }),
      req.body.fromCash !== false,
      str(req.body.note, 'Note', { max: 120 }),
    ]);
    res.status(201).json({ ok: true });
  });

  api.delete('/expenses/:id', allow('owner'), async (req, res) => {
    await db.query('DELETE FROM expenses WHERE id = $1', [int(Number(req.params.id), 'Id', { min: 1 })]);
    res.json({ ok: true });
  });

  api.get('/dayclose', allow('owner', 'counter', 'cashier'), async (req, res) => {
    const day = await today();
    const [closed] = await db.query(
      `SELECT opening, cash_sales AS "cashSales", cash_out AS "cashOut", expected, counted, note,
              closed_by AS "closedBy" FROM day_closes WHERE day = $1`,
      [day]
    );
    res.json({ day, ...(await cashFor(db.query, day)), closed: closed || null });
  });

  api.post('/dayclose', allow('owner', 'counter', 'cashier'), async (req, res) => {
    const opening = int(req.body.opening, 'Opening cash', { max: 1e9 });
    const counted = int(req.body.counted, 'Cash counted', { max: 1e9 });
    const note = str(req.body.note, 'Note', { max: 200 });
    const day = await today();
    const result = await db.tx(async (q) => {
      const [existing] = await q('SELECT 1 FROM day_closes WHERE day = $1', [day]);
      if (existing && req.user.role !== 'owner') {
        throw new HttpError(409, 'Today is already closed. Ask the owner to redo it.');
      }
      const { cashSales, cashOut } = await cashFor(q, day);
      const expected = opening + cashSales - cashOut;
      await q(
        `INSERT INTO day_closes (day, opening, cash_sales, cash_out, expected, counted, note, closed_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (day) DO UPDATE SET opening=EXCLUDED.opening, cash_sales=EXCLUDED.cash_sales,
           cash_out=EXCLUDED.cash_out, expected=EXCLUDED.expected, counted=EXCLUDED.counted,
           note=EXCLUDED.note, closed_by=EXCLUDED.closed_by, created_at=now()`,
        [day, opening, cashSales, cashOut, expected, counted, note, req.user.name]
      );
      return { expected, difference: counted - expected };
    });
    res.json(result);
  });

  api.get('/reports', allow('owner'), async (req, res) => {
    const { from, to } = await range(req);
    const args = [from, to];
    const between = 'day BETWEEN $1 AND $2';
    const oBetween = 'o.day BETWEEN $1 AND $2';
    const [totals] = await db.query(
      `SELECT COUNT(*) AS orders, COALESCE(SUM(total),0) AS gross, COALESCE(SUM(tax),0) AS tax,
              COALESCE(SUM(commission),0) AS commission FROM orders WHERE ${between} AND ${SOLD}`,
      args
    );
    const [{ food }] = await db.query(
      `SELECT COALESCE(ROUND(SUM(l.cost * l.qty)),0) AS food FROM order_lines l JOIN orders o ON o.id = l.order_id
       WHERE ${oBetween} AND o.${SOLD}`,
      args
    );
    const [{ cancelled }] = await db.query(
      `SELECT COALESCE(ROUND(SUM(l.cost * l.qty)),0) AS cancelled FROM order_lines l JOIN orders o ON o.id = l.order_id
       WHERE ${oBetween} AND o.status = 'cancelled' AND o.stock_used`,
      args
    );
    const [{ wasted }] = await db.query(
      `SELECT COALESCE(SUM(value),0) AS wasted FROM stock_moves WHERE ${between} AND kind = 'waste'`,
      args
    );
    const [{ bought }] = await db.query(
      `SELECT COALESCE(SUM(value),0) AS bought FROM stock_moves WHERE ${between} AND kind = 'buy'`,
      args
    );
    const expenses = await db.query(
      `SELECT category, SUM(amount) AS amount FROM expenses WHERE ${between} GROUP BY category ORDER BY amount DESC`,
      args
    );
    const bySource = await db.query(
      `SELECT source, COUNT(*) AS orders, SUM(total - tax) AS sales, SUM(commission) AS commission
       FROM orders WHERE ${between} AND ${SOLD} GROUP BY source ORDER BY sales DESC`,
      args
    );
    const byDay = await db.query(
      `SELECT day, COUNT(*) AS orders, SUM(total - tax) AS sales FROM orders
       WHERE ${between} AND ${SOLD} GROUP BY day ORDER BY day`,
      args
    );
    const dishes = await db.query(
      `SELECT l.name, SUM(l.qty) AS qty, ROUND(SUM(l.total - l.tax)) AS sales, BOOL_OR(l.cost = 0) AS "noRecipe"
       FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE ${oBetween} AND o.${SOLD}
       GROUP BY l.name ORDER BY qty DESC, sales DESC`,
      args
    );
    const closes = await db.query(
      `SELECT day, expected, counted, closed_by AS "closedBy" FROM day_closes WHERE ${between} ORDER BY day DESC`,
      args
    );
    const [refunds] = await db.query(
      `SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS amount, COALESCE(SUM(tax),0) AS tax FROM refunds WHERE ${between}`,
      args
    );
    // Goods that went back on the shelf are no longer a cost.
    const [{ restocked }] = await db.query(
      `SELECT COALESCE(ROUND(SUM(l.cost * rl.qty)),0) AS restocked FROM refund_lines rl
       JOIN refunds r ON r.id = rl.refund_id JOIN order_lines l ON l.id = rl.line_id
       WHERE r.day BETWEEN $1 AND $2 AND rl.restocked`,
      args
    );
    const [{ discounts }] = await db.query(
      `SELECT (SELECT COALESCE(SUM(discount),0) FROM bills WHERE status = 'paid' AND paid_day BETWEEN $1 AND $2)
            + (SELECT COALESCE(SUM(p.discount),0) FROM party_orders p JOIN orders o ON o.party_id = p.id
               WHERE o.status <> 'cancelled' AND o.day BETWEEN $1 AND $2) AS discounts`,
      args
    );
    const [{ packaged }] = await db.query(
      `SELECT COALESCE(SUM(l.total - l.tax),0) AS packaged FROM order_lines l JOIN orders o ON o.id = l.order_id
       WHERE ${oBetween} AND o.${SOLD} AND l.kind = 'packaged'`,
      args
    );
    const gstRates = await db.query(
      `SELECT l.gst_rate AS rate, SUM(l.total - l.tax) AS taxable, SUM(l.tax) AS tax
       FROM order_lines l JOIN orders o ON o.id = l.order_id
       WHERE ${oBetween} AND o.${SOLD} AND l.tax > 0 GROUP BY l.gst_rate ORDER BY l.gst_rate`,
      args
    );
    const collected = await db.query(
      `SELECT method, SUM(amount) AS amount FROM (
         SELECT payment AS method, total AS amount FROM orders
         WHERE paid_day BETWEEN $1 AND $2 AND payment IS NOT NULL AND status <> 'cancelled'
           AND bill_id IS NULL AND party_id IS NULL
         UNION ALL SELECT method, amount FROM payments WHERE day BETWEEN $1 AND $2
       ) money GROUP BY method ORDER BY amount DESC`,
      args
    );
    const removed = await db.query(
      `SELECT day, name, qty, amount, cooked, reason, by_name AS "by" FROM cancelled_items
       WHERE ${between} ORDER BY id DESC LIMIT 30`,
      args
    );
    // Where every ingredient went, whichever counter sold the food.
    const usage = await db.query(
      `SELECT i.id, i.name, i.unit, i.retail, i.qty AS stock,
         COALESCE(SUM(-m.qty) FILTER (WHERE m.kind = 'use' AND o.status <> 'cancelled' AND o.source NOT IN ('dinein','takeaway','party')),0) AS delivery,
         COALESCE(SUM(-m.qty) FILTER (WHERE m.kind = 'use' AND o.status <> 'cancelled' AND o.source IN ('dinein','takeaway')),0)
           - COALESCE(SUM(m.qty) FILTER (WHERE m.kind = 'return'),0) AS restaurant,
         COALESCE(SUM(-m.qty) FILTER (WHERE m.kind = 'use' AND o.status <> 'cancelled' AND o.source = 'party'),0) AS party,
         COALESCE(SUM(-m.qty) FILTER (WHERE m.kind = 'waste' OR m.kind = 'use' AND o.status = 'cancelled'),0) AS wasted,
         COALESCE(SUM(m.qty) FILTER (WHERE m.kind = 'count'),0) AS counted,
         COALESCE(SUM(m.qty) FILTER (WHERE m.kind = 'buy'),0) AS bought
       FROM items i
       LEFT JOIN stock_moves m ON m.item_id = i.id AND m.day BETWEEN $1 AND $2
       LEFT JOIN orders o ON o.id = m.order_id
       WHERE i.active GROUP BY i.id ORDER BY i.retail, i.name`,
      args
    );
    const spent = expenses.reduce((sum, e) => sum + e.amount, 0);
    const tax = totals.tax - refunds.tax;
    const sales = totals.gross - totals.tax - (refunds.amount - refunds.tax);
    const waste = wasted + cancelled;
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      days.push(byDay.find((r) => r.day === d) || { day: d, orders: 0, sales: 0 });
    }
    res.json({
      from,
      to,
      orders: totals.orders,
      gross: totals.gross - refunds.amount,
      tax,
      sales,
      commission: totals.commission,
      foodCost: food - restocked,
      waste,
      expenses,
      expenseTotal: spent,
      profit: sales - totals.commission - (food - restocked) - waste - spent,
      refunds: { count: refunds.n, amount: refunds.amount },
      discounts,
      packagedSales: packaged,
      gstRates,
      collected,
      removed,
      usage: usage.filter((u) => ['delivery', 'restaurant', 'party', 'wasted', 'counted', 'bought'].some((k) => Math.abs(u[k]) > 0.0005)),
      stockBought: bought,
      bySource: bySource.map((r) => ({ ...r, name: SOURCES[r.source] })),
      byDay: days,
      topDishes: dishes.slice(0, 8),
      dishesWithoutRecipe: dishes.filter((d) => d.noRecipe).length,
      dayCloses: closes,
    });
  });

  function sendCsv(res, name, rows) {
    res.set('Content-Disposition', `attachment; filename="${name}"`);
    res.type('text/csv').send(toCsv(rows));
  }

  api.get('/export/orders.csv', allow('owner'), async (req, res) => {
    const { from, to } = await range(req);
    const rows = await db.query('SELECT * FROM orders WHERE day BETWEEN $1 AND $2 ORDER BY id', [from, to]);
    const orders = await withLines(db.query, rows, 'owner');
    const rupees = (p) => p / 100;
    sendCsv(res, `orders_${from}_${to}.csv`, [
      ['Date', 'Order', 'Source', 'Status', 'Customer', 'Phone', 'Items', 'Subtotal', 'GST', 'Total', 'Commission', 'Payment', 'Table', 'Invoice'],
      ...orders.map((o) => [
        o.day,
        o.number,
        SOURCES[o.source],
        o.status,
        o.customerName,
        o.customerPhone,
        o.lines.map((l) => `${l.qty} x ${l.name}`).join('; '),
        rupees(o.subtotal),
        rupees(o.tax),
        rupees(o.total),
        rupees(o.commission),
        o.payment || (o.billId ? 'on table bill' : o.partyId ? 'on party booking' : 'unpaid'),
        o.tableName,
        o.invoiceNo || '',
      ]),
    ]);
  });

  // Every invoice and credit note in number order, for the accountant.
  api.get('/export/invoices.csv', allow('owner'), async (req, res) => {
    const { from, to } = await range(req);
    const rows = await db.query(
      `SELECT paid_day AS day, invoice_no AS number, kind AS type, status, customer_name AS customer, total, tax
         FROM bills WHERE invoice_no IS NOT NULL AND paid_day BETWEEN $1 AND $2
       UNION ALL
       SELECT COALESCE(paid_day, day), invoice_no, source, status, customer_name, total, tax
         FROM orders WHERE invoice_no IS NOT NULL AND COALESCE(paid_day, day) BETWEEN $1 AND $2
       UNION ALL
       SELECT o.day, p.invoice_no, 'party', p.status, p.customer_name, p.total, p.tax
         FROM party_orders p JOIN orders o ON o.party_id = p.id WHERE p.invoice_no IS NOT NULL AND o.day BETWEEN $1 AND $2
       UNION ALL
       SELECT r.day, r.credit_no, 'credit note for ' || b.invoice_no, 'paid', b.customer_name, -r.amount, -r.tax
         FROM refunds r JOIN bills b ON b.id = r.bill_id WHERE r.day BETWEEN $1 AND $2
       ORDER BY 1, 2`,
      [from, to]
    );
    sendCsv(res, `invoices_${from}_${to}.csv`, [
      ['Date', 'Number', 'Type', 'Status', 'Customer', 'Taxable value', 'CGST', 'SGST', 'Total'],
      ...rows.map((r) => {
        const cancelled = r.status === 'cancelled';
        const tax = cancelled ? 0 : r.tax;
        const total = cancelled ? 0 : r.total;
        const half = Math.trunc(tax / 2);
        const type = SOURCES[r.type] || r.type;
        return [r.day, r.number, type, cancelled ? 'cancelled' : 'valid', r.customer, (total - tax) / 100, half / 100, (tax - half) / 100, total / 100];
      }),
    ]);
  });

  api.get('/export/expenses.csv', allow('owner'), async (req, res) => {
    const { from, to } = await range(req);
    const rows = await db.query('SELECT * FROM expenses WHERE day BETWEEN $1 AND $2 ORDER BY day, id', [from, to]);
    sendCsv(res, `expenses_${from}_${to}.csv`, [
      ['Date', 'Category', 'Amount', 'Paid from cash', 'Note'],
      ...rows.map((e) => [e.day, e.category, e.amount / 100, e.from_cash ? 'yes' : 'no', e.note]),
    ]);
  });
};
