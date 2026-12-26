// Stock items, purchases, wastage, counts and suppliers.
const { HttpError, bad, str, num, int, oneOf, phone, date, todayIn, addDays } = require('../util');
const { getSettings } = require('../settings');

const UNITS = ['kg', 'g', 'l', 'ml', 'pcs', 'packet'];
const idOf = (req) => int(Number(req.params.id), 'Id', { min: 1 });
const optionalDate = (v) => (v ? date(v, 'Expiry date') : null);
const optionalId = (v) => (v ? int(v, 'Supplier', { min: 1 }) : null);

function parseItem(body) {
  return {
    name: str(body.name, 'Item name', { max: 60, required: true }),
    minQty: num(body.minQty ?? 0, 'Alert level'),
    cost: num(body.cost ?? 0, 'Cost'),
    expiry: optionalDate(body.expiry),
    supplierId: optionalId(body.supplierId),
    packing: Boolean(body.packing),
  };
}

async function checkSupplier(q, id) {
  if (id && !(await q('SELECT 1 FROM suppliers WHERE id = $1', [id])).length) throw bad('Supplier not found');
}

async function lockItem(q, id) {
  const [item] = await q('SELECT * FROM items WHERE id = $1 AND active FOR UPDATE', [id]);
  if (!item) throw new HttpError(404, 'Item not found');
  return item;
}

module.exports = ({ api, db, allow }) => {
  const today = async () => todayIn((await getSettings(db.query)).timezone);

  api.get('/stock', allow('owner', 'counter', 'kitchen', 'cashier'), async (req, res) => {
    const day = await today();
    const soon = addDays(day, 3);
    const rows = await db.query(
      `SELECT i.*, s.name AS supplier_name FROM items i LEFT JOIN suppliers s ON s.id = i.supplier_id
       WHERE i.active ORDER BY i.name`
    );
    const items = rows.map((i) => ({
      id: i.id,
      name: i.name,
      unit: i.unit,
      qty: i.qty,
      minQty: i.min_qty,
      cost: req.user.role === 'kitchen' ? undefined : i.cost,
      expiry: i.qty > 0 ? i.expiry : null,
      supplierId: i.supplier_id,
      supplierName: i.supplier_name,
      packing: i.packing,
      low: i.qty <= 0 || (i.min_qty > 0 && i.qty <= i.min_qty),
      expired: i.qty > 0 && i.expiry !== null && i.expiry < day,
      expiring: i.qty > 0 && i.expiry !== null && i.expiry >= day && i.expiry <= soon,
    }));
    res.json({ today: day, items });
  });

  api.post('/items', allow('owner', 'counter'), async (req, res) => {
    const item = parseItem(req.body);
    const unit = oneOf(req.body.unit, 'unit', UNITS);
    const qty = num(req.body.qty ?? 0, 'Quantity');
    const day = await today();
    const id = await db.tx(async (q) => {
      await checkSupplier(q, item.supplierId);
      const [row] = await q(
        `INSERT INTO items (name, unit, qty, min_qty, cost, expiry, supplier_id, packing)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [item.name, unit, qty, item.minQty, item.cost, item.expiry, item.supplierId, item.packing]
      );
      if (qty > 0) {
        await q(`INSERT INTO stock_moves (item_id, kind, qty, value, day) VALUES ($1,'open',$2,$3,$4)`, [
          row.id, qty, Math.round(qty * item.cost), day,
        ]);
      }
      return row.id;
    });
    res.status(201).json({ id });
  });

  api.put('/items/:id', allow('owner', 'counter'), async (req, res) => {
    const item = parseItem(req.body);
    const id = idOf(req);
    await db.tx(async (q) => {
      const current = await lockItem(q, id);
      await checkSupplier(q, item.supplierId);
      if (req.body.active === false) {
        if (current.retail) throw bad('This is a shop product. Remove it under More → Shop products.');
        const used = await q(
          'SELECT d.name FROM recipes r JOIN dishes d ON d.id = r.dish_id WHERE r.item_id = $1 AND d.active LIMIT 4',
          [id]
        );
        if (used.length) throw bad(`Used in recipes: ${used.map((u) => u.name).join(', ')}. Remove it there first.`);
        await q('DELETE FROM recipes WHERE item_id = $1', [id]);
      }
      await q(
        `UPDATE items SET name=$1, min_qty=$2, cost=$3, expiry=$4, supplier_id=$5, active=$6, packing=$7 WHERE id=$8`,
        [item.name, item.minQty, item.cost, item.expiry, item.supplierId, req.body.active !== false, item.packing, id]
      );
    });
    res.json({ ok: true });
  });

  api.post('/items/:id/waste', allow('owner', 'counter', 'kitchen', 'cashier'), async (req, res) => {
    const id = idOf(req);
    const qty = num(req.body.qty, 'Quantity', { min: 0.0001 });
    const note = str(req.body.note, 'Reason', { max: 120 });
    const day = await today();
    await db.tx(async (q) => {
      const item = await lockItem(q, id);
      if (qty > item.qty + 1e-9) throw bad(`Only ${Math.max(item.qty, 0)} ${item.unit} in stock`);
      await q('UPDATE items SET qty = qty - $1 WHERE id = $2', [qty, id]);
      await q(`INSERT INTO stock_moves (item_id, kind, qty, value, note, day) VALUES ($1,'waste',$2,$3,$4,$5)`, [
        id, -qty, Math.round(qty * item.cost), note, day,
      ]);
    });
    res.json({ ok: true });
  });

  // "I counted the shelf and there is this much" — records the difference.
  api.post('/items/:id/count', allow('owner', 'counter', 'cashier'), async (req, res) => {
    const id = idOf(req);
    const qty = num(req.body.qty, 'Quantity');
    const note = str(req.body.note, 'Note', { max: 120 });
    const day = await today();
    await db.tx(async (q) => {
      const item = await lockItem(q, id);
      const change = qty - item.qty;
      await q('UPDATE items SET qty = $1 WHERE id = $2', [qty, id]);
      await q(`INSERT INTO stock_moves (item_id, kind, qty, value, note, day) VALUES ($1,'count',$2,$3,$4,$5)`, [
        id, change, Math.round(change * item.cost), note, day,
      ]);
    });
    res.json({ ok: true });
  });

  api.get('/items/:id/history', allow('owner', 'counter', 'cashier'), async (req, res) => {
    res.json(
      await db.query(
        `SELECT m.id, m.kind, m.qty, m.value, m.note, m.day, o.number AS "orderNumber"
         FROM stock_moves m LEFT JOIN orders o ON o.id = m.order_id
         WHERE m.item_id = $1 ORDER BY m.id DESC LIMIT 30`,
        [idOf(req)]
      )
    );
  });

  api.post('/purchases', allow('owner', 'counter', 'cashier'), async (req, res) => {
    const supplierId = optionalId(req.body.supplierId);
    const fromCash = Boolean(req.body.fromCash);
    if (!Array.isArray(req.body.lines) || !req.body.lines.length || req.body.lines.length > 60) {
      throw bad('Add at least one item');
    }
    const lines = req.body.lines.map((l) => ({
      itemId: int(l?.itemId, 'Item', { min: 1 }),
      qty: num(l.qty, 'Quantity', { min: 0.0001 }),
      amount: int(l.amount, 'Amount paid', { max: 1e9 }),
      expiry: optionalDate(l.expiry),
    }));
    const day = await today();
    await db.tx(async (q) => {
      await checkSupplier(q, supplierId);
      for (const line of lines.sort((a, b) => a.itemId - b.itemId)) {
        const item = await lockItem(q, line.itemId);
        const onHand = Math.max(item.qty, 0);
        const cost = (onHand * item.cost + line.amount) / (onHand + line.qty);
        // Keep the earliest expiry while old stock remains on the shelf.
        const dates = [onHand > 0 ? item.expiry : null, line.expiry].filter(Boolean).sort();
        await q('UPDATE items SET qty = qty + $1, cost = $2, expiry = $3 WHERE id = $4', [
          line.qty, cost, dates[0] || null, line.itemId,
        ]);
        await q(
          `INSERT INTO stock_moves (item_id, kind, qty, value, from_cash, supplier_id, day)
           VALUES ($1,'buy',$2,$3,$4,$5,$6)`,
          [line.itemId, line.qty, line.amount, fromCash, supplierId, day]
        );
      }
    });
    res.status(201).json({ ok: true });
  });

  api.get('/suppliers', allow('owner', 'counter', 'cashier'), async (req, res) => {
    res.json(await db.query('SELECT id, name, phone FROM suppliers WHERE active ORDER BY name'));
  });

  api.post('/suppliers', allow('owner', 'counter'), async (req, res) => {
    const name = str(req.body.name, 'Supplier name', { max: 60, required: true });
    const [row] = await db.query('INSERT INTO suppliers (name, phone) VALUES ($1, $2) RETURNING id', [
      name,
      phone(req.body.phone),
    ]);
    res.status(201).json(row);
  });

  api.put('/suppliers/:id', allow('owner', 'counter'), async (req, res) => {
    const name = str(req.body.name, 'Supplier name', { max: 60, required: true });
    const rows = await db.query('UPDATE suppliers SET name=$1, phone=$2, active=$3 WHERE id=$4 RETURNING id', [
      name,
      phone(req.body.phone),
      req.body.active !== false,
      idOf(req),
    ]);
    if (!rows.length) throw new HttpError(404, 'Supplier not found');
    res.json({ ok: true });
  });
};
