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
    const [{ sales }] = await q(
      `SELECT COALESCE(SUM(total), 0) AS sales FROM orders
       WHERE paid_day = $1 AND payment = 'cash' AND status <> 'cancelled'`,
      [day]
    );
    const [{ spent }] = await q('SELECT COALESCE(SUM(amount), 0) AS spent FROM expenses WHERE day = $1 AND from_cash', [day]);
    const [{ bought }] = await q(
      'SELECT COALESCE(SUM(value), 0) AS bought FROM stock_moves WHERE day = $1 AND from_cash',
      [day]
    );
    return { cashSales: sales, cashOut: spent + bought };
  }

  api.get('/expenses', allow('owner', 'counter'), async (req, res) => {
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

  api.post('/expenses', allow('owner', 'counter'), async (req, res) => {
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

  api.get('/dayclose', allow('owner', 'counter'), async (req, res) => {
    const day = await today();
    const [closed] = await db.query(
      `SELECT opening, cash_sales AS "cashSales", cash_out AS "cashOut", expected, counted, note,
              closed_by AS "closedBy" FROM day_closes WHERE day = $1`,
      [day]
    );
    res.json({ day, ...(await cashFor(db.query, day)), closed: closed || null });
  });

  api.post('/dayclose', allow('owner', 'counter'), async (req, res) => {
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
      `SELECT COALESCE(SUM(l.cost * l.qty),0) AS food FROM order_lines l JOIN orders o ON o.id = l.order_id
       WHERE ${oBetween} AND o.${SOLD}`,
      args
    );
    const [{ cancelled }] = await db.query(
      `SELECT COALESCE(SUM(l.cost * l.qty),0) AS cancelled FROM order_lines l JOIN orders o ON o.id = l.order_id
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
      `SELECT l.name, SUM(l.qty) AS qty, SUM(l.price * l.qty) AS sales, BOOL_OR(l.cost = 0) AS "noRecipe"
       FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE ${oBetween} AND o.${SOLD}
       GROUP BY l.name ORDER BY qty DESC, sales DESC`,
      args
    );
    const closes = await db.query(
      `SELECT day, expected, counted, closed_by AS "closedBy" FROM day_closes WHERE ${between} ORDER BY day DESC`,
      args
    );
    const spent = expenses.reduce((sum, e) => sum + e.amount, 0);
    const sales = totals.gross - totals.tax;
    const waste = wasted + cancelled;
    const days = [];
    for (let d = from; d <= to; d = addDays(d, 1)) {
      days.push(byDay.find((r) => r.day === d) || { day: d, orders: 0, sales: 0 });
    }
    res.json({
      from,
      to,
      orders: totals.orders,
      gross: totals.gross,
      tax: totals.tax,
      sales,
      commission: totals.commission,
      foodCost: food,
      waste,
      expenses,
      expenseTotal: spent,
      profit: sales - totals.commission - food - waste - spent,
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
      ['Date', 'Order', 'Source', 'Status', 'Customer', 'Phone', 'Items', 'Subtotal', 'GST', 'Total', 'Commission', 'Payment'],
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
        o.payment || 'unpaid',
      ]),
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
