// Party and bulk orders: quote, advance, what to buy, cooking and the balance.
const { HttpError, bad, str, int, oneOf, phone, date, todayIn } = require('../util');
const { getSettings } = require('../settings');
const { loadLines, insertOrder, rememberCustomer } = require('../orders');
const { priceLines, roundOff, taxByRate, nextNumber } = require('../pricing');
const { upiFor } = require('../upi');

const STAFF = ['owner', 'counter', 'cashier'];
const METHODS = ['cash', 'upi', 'card'];
const idOf = (req) => int(Number(req.params.id), 'Party', { min: 1 });

const PAID = '(SELECT COALESCE(SUM(amount), 0) FROM payments WHERE party_id = p.id)';
const KITCHEN = `(SELECT status FROM orders WHERE party_id = p.id AND status <> 'cancelled' ORDER BY id DESC LIMIT 1)`;

function parseParty(body) {
  const time = str(body.time, 'Time', { max: 5 });
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw bad('Time should look like 19:30');
  return {
    eventDate: date(body.eventDate, 'Party date'),
    time,
    name: str(body.name, 'Customer name', { max: 60, required: true }),
    phone: phone(body.phone),
    address: str(body.address, 'Address', { max: 250 }),
    note: str(body.note, 'Note', { max: 300 }),
    guests: int(body.guests || 0, 'Guests', { max: 100000 }),
    discount: int(body.discount || 0, 'Discount', { max: 1e9 }),
  };
}

// The same GST rules as any other sale, rounded to the rupee.
async function priceParty(q, settings, body) {
  const lines = await loadLines(q, settings, body.lines, { channel: 'party', source: 'party', maxQty: 10000 });
  const money = priceLines(lines, { discountValue: body.discount || 0 });
  money.lines.forEach((priced, i) => Object.assign(lines[i], priced));
  const off = roundOff(money.total);
  return { lines, subtotal: money.subtotal, discount: money.discount, tax: money.tax, roundOff: off, total: money.total + off };
}

async function saveLines(q, partyId, lines) {
  await q('DELETE FROM party_lines WHERE party_id = $1', [partyId]);
  for (const l of lines) {
    await q('INSERT INTO party_lines (party_id, dish_id, name, price, qty) VALUES ($1,$2,$3,$4,$5)', [
      partyId, l.dishId, l.name, l.price, l.qty,
    ]);
  }
}

async function lockParty(q, id) {
  const [party] = await q('SELECT * FROM party_orders WHERE id = $1 FOR UPDATE', [id]);
  if (!party) throw new HttpError(404, 'Party order not found');
  if (party.status === 'cancelled') throw new HttpError(409, 'This booking was cancelled');
  return party;
}

const kitchenOrder = async (q, partyId) =>
  (await q(`SELECT * FROM orders WHERE party_id = $1 AND status <> 'cancelled' ORDER BY id DESC LIMIT 1`, [partyId]))[0] || null;

// What this party needs, what is on the shelf, and what other booked parties before it will take.
async function ingredientsFor(q, party, today) {
  const need = await q(
    `SELECT i.id, i.name, i.unit, i.qty AS stock, i.cost, SUM(r.qty * l.qty) AS need
     FROM party_lines l JOIN recipes r ON r.dish_id = l.dish_id JOIN items i ON i.id = r.item_id
     WHERE l.party_id = $1 GROUP BY i.id ORDER BY i.name`,
    [party.id]
  );
  const others = await q(
    `SELECT r.item_id, SUM(r.qty * l.qty) AS qty
     FROM party_orders p JOIN party_lines l ON l.party_id = p.id JOIN recipes r ON r.dish_id = l.dish_id
     WHERE p.id <> $1 AND p.status = 'confirmed' AND p.event_date BETWEEN $2 AND $3
       AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.party_id = p.id AND o.stock_used)
     GROUP BY r.item_id`,
    [party.id, today, party.event_date]
  );
  const round = (n) => Math.round(n * 1000) / 1000;
  return need.map((row) => {
    const other = others.find((o) => o.item_id === row.id)?.qty || 0;
    const short = Math.max(0, row.need + other - Math.max(row.stock, 0));
    return {
      itemId: row.id,
      name: row.name,
      unit: row.unit,
      need: round(row.need),
      stock: round(row.stock),
      otherParties: round(other),
      short: round(short),
      cost: Math.round(short * row.cost),
    };
  });
}

module.exports = ({ api, db, allow }) => {
  api.get('/parties', allow(...STAFF), async (req, res) => {
    const s = await getSettings(db.query);
    const today = todayIn(s.timezone);
    const past = req.query.view === 'past';
    // A finished party stays in the main list until it is paid in full.
    const current = `p.status <> 'cancelled' AND (p.event_date >= $1 OR ${PAID} < p.total)`;
    const parties = await db.query(
      `SELECT p.id, p.event_date AS "eventDate", p.event_time AS "time", p.customer_name AS name, p.guests, p.status,
              p.total, ${PAID} AS paid, ${KITCHEN} AS kitchen
       FROM party_orders p WHERE ${past ? `NOT (${current})` : current}
       ORDER BY p.event_date ${past ? 'DESC' : 'ASC'}, p.id LIMIT 100`,
      [today]
    );
    res.json({ today, parties });
  });

  api.get('/parties/:id', allow(...STAFF), async (req, res) => {
    const id = idOf(req);
    const s = await getSettings(db.query);
    const [p] = await db.query('SELECT * FROM party_orders WHERE id = $1', [id]);
    if (!p) throw new HttpError(404, 'Party order not found');
    const lines = await db.query('SELECT dish_id AS "dishId", name, price, qty FROM party_lines WHERE party_id = $1 ORDER BY id', [id]);
    const payments = await db.query('SELECT method, amount, day FROM payments WHERE party_id = $1 ORDER BY id', [id]);
    const paid = payments.reduce((n, x) => n + x.amount, 0);
    const order = await kitchenOrder(db.query, id);
    const noRecipe = await db.query(
      `SELECT DISTINCT l.name FROM party_lines l WHERE l.party_id = $1
       AND NOT EXISTS (SELECT 1 FROM recipes r WHERE r.dish_id = l.dish_id)`,
      [id]
    );
    const rate = (s.sources.party?.charge ?? true) ? s.taxRate : 0;
    const priced = priceLines(
      lines.map((l) => ({ ...l, gstRate: rate, taxIncl: s.taxIncluded })),
      { discountValue: p.discount }
    );
    const due = p.status === 'cancelled' ? 0 : p.total - paid;
    res.json({
      id: p.id,
      eventDate: p.event_date,
      time: p.event_time,
      name: p.customer_name,
      phone: p.customer_phone,
      address: p.address,
      note: p.note,
      guests: p.guests,
      status: p.status,
      subtotal: p.subtotal,
      discount: p.discount,
      tax: p.tax,
      roundOff: p.round_off,
      total: p.total,
      taxIncluded: s.taxIncluded,
      taxes: taxByRate(priced.lines.map((l) => ({ ...l, gstRate: rate }))),
      invoiceNo: p.invoice_no,
      today: todayIn(s.timezone),
      lines,
      payments,
      paid,
      due,
      kitchen: order?.status || null,
      cooked: Boolean(order?.stock_used),
      ingredients: await ingredientsFor(db.query, p, todayIn(s.timezone)),
      noRecipe: noRecipe.map((r) => r.name),
      business: { name: s.businessName, address: s.address, phone: s.phone, gstin: s.gstin, fssai: s.fssai, receiptWidth: s.receiptWidth },
      upi: due > 0 ? await upiFor(s, { total: due, note: `Party ${p.id}` }) : null,
    });
  });

  api.post('/parties', allow(...STAFF), async (req, res) => {
    const p = parseParty(req.body);
    const s = await getSettings(db.query);
    if (p.eventDate < todayIn(s.timezone)) throw bad('The party date is in the past');
    const id = await db.tx(async (q) => {
      const money = await priceParty(q, s, req.body);
      const [row] = await q(
        `INSERT INTO party_orders (event_date, event_time, customer_name, customer_phone, address, note, guests,
                                   subtotal, discount, tax, round_off, total, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
        [p.eventDate, p.time, p.name, p.phone, p.address, p.note, p.guests,
          money.subtotal, money.discount, money.tax, money.roundOff, money.total, req.user.name]
      );
      await saveLines(q, row.id, money.lines);
      await rememberCustomer(q, { customer_name: p.name, customer_phone: p.phone, customer_address: p.address });
      return row.id;
    });
    res.status(201).json({ id });
  });

  api.put('/parties/:id', allow(...STAFF), async (req, res) => {
    const id = idOf(req);
    const p = parseParty(req.body);
    const s = await getSettings(db.query);
    await db.tx(async (q) => {
      await lockParty(q, id);
      if (await kitchenOrder(q, id)) throw new HttpError(409, 'It has already gone to the kitchen');
      const money = await priceParty(q, s, req.body);
      const [{ paid }] = await q('SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE party_id = $1', [id]);
      if (money.total < paid) throw bad('The new total is less than the advance already taken');
      await q(
        `UPDATE party_orders SET event_date=$1, event_time=$2, customer_name=$3, customer_phone=$4, address=$5, note=$6,
           guests=$7, subtotal=$8, discount=$9, tax=$10, round_off=$11, total=$12 WHERE id=$13`,
        [p.eventDate, p.time, p.name, p.phone, p.address, p.note, p.guests,
          money.subtotal, money.discount, money.tax, money.roundOff, money.total, id]
      );
      await saveLines(q, id, money.lines);
    });
    res.json({ ok: true });
  });

  api.post('/parties/:id/confirm', allow(...STAFF), async (req, res) => {
    const id = idOf(req);
    await db.tx(async (q) => {
      await lockParty(q, id);
      await q(`UPDATE party_orders SET status = 'confirmed' WHERE id = $1`, [id]);
    });
    res.json({ ok: true });
  });

  // An advance confirms the booking.
  api.post('/parties/:id/payments', allow(...STAFF), async (req, res) => {
    const id = idOf(req);
    const method = oneOf(req.body.method, 'payment type', METHODS);
    const amount = int(req.body.amount, 'Amount', { min: 1, max: 1e9 });
    const s = await getSettings(db.query);
    await db.tx(async (q) => {
      const party = await lockParty(q, id);
      const [{ paid }] = await q('SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE party_id = $1', [id]);
      if (amount > party.total - paid) throw bad('That is more than the balance');
      await q('INSERT INTO payments (party_id, method, amount, day, taken_by) VALUES ($1,$2,$3,$4,$5)', [
        id, method, amount, todayIn(s.timezone), req.user.name,
      ]);
      await q(`UPDATE party_orders SET status = 'confirmed' WHERE id = $1`, [id]);
    });
    res.status(201).json({ ok: true });
  });

  // On the day: a kitchen ticket at the quoted prices. Stock reduces when cooking starts.
  api.post('/parties/:id/kitchen', allow(...STAFF), async (req, res) => {
    const id = idOf(req);
    const s = await getSettings(db.query);
    await db.tx(async (q) => {
      const party = await lockParty(q, id);
      if (party.status !== 'confirmed') throw new HttpError(409, 'Confirm the booking first');
      if (await kitchenOrder(q, id)) throw new HttpError(409, 'It is already in the kitchen');
      const booked = await q('SELECT dish_id AS "dishId", price, qty FROM party_lines WHERE party_id = $1 ORDER BY id', [id]);
      const money = await priceParty(q, s, { lines: booked, discount: party.discount });
      // The quote is what the customer agreed to, even if the GST setting changed since.
      const invoiceNo = party.invoice_no || (await nextNumber(q, todayIn(s.timezone)));
      await insertOrder(
        q,
        s,
        {
          source: 'party',
          status: 'new',
          note: [party.note, party.event_time && `Needed by ${party.event_time}`].filter(Boolean).join(' · '),
          customerName: party.customer_name,
          customerPhone: party.customer_phone,
          customerAddress: party.address,
          subtotal: party.subtotal,
          tax: money.tax,
          total: party.total,
          partyId: id,
          tableName: party.guests ? `${party.guests} guests` : '',
        },
        money.lines
      );
      await q('UPDATE party_orders SET invoice_no = $1, tax = $2 WHERE id = $3', [invoiceNo, money.tax, id]);
    });
    res.status(201).json({ ok: true });
  });

  api.post('/parties/:id/cancel', allow(...STAFF), async (req, res) => {
    const id = idOf(req);
    const refund = int(req.body.refund || 0, 'Amount returned', { max: 1e9 });
    const method = refund ? oneOf(req.body.method, 'payment type', METHODS) : null;
    const s = await getSettings(db.query);
    await db.tx(async (q) => {
      await lockParty(q, id);
      const order = await kitchenOrder(q, id);
      if (order?.status === 'done') throw new HttpError(409, 'This party has already been served');
      const [{ paid }] = await q('SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE party_id = $1', [id]);
      if (refund > paid) throw bad('That is more than was received');
      // Food already cooked stays used, so it shows up as waste.
      if (order) await q(`UPDATE orders SET status = 'cancelled' WHERE id = $1`, [order.id]);
      if (refund) {
        await q('INSERT INTO payments (party_id, method, amount, day, taken_by) VALUES ($1,$2,$3,$4,$5)', [
          id, method, -refund, todayIn(s.timezone), req.user.name,
        ]);
      }
      await q(`UPDATE party_orders SET status = 'cancelled' WHERE id = $1`, [id]);
    });
    res.json({ ok: true });
  });
};
