// Packaged goods sold over the counter. Each one sells from its own stock item.
const { HttpError, bad, str, num, int, oneOf, date, todayIn } = require('../util');
const { getSettings } = require('../settings');

const idOf = (req) => int(Number(req.params.id), 'Id', { min: 1 });

function parseProduct(body) {
  const hsn = str(body.hsn, 'HSN code', { max: 8 });
  if (hsn && !/^\d{4,8}$/.test(hsn)) throw bad('HSN code is 4 to 8 digits');
  return {
    name: str(body.name, 'Product name', { max: 60, required: true }),
    category: str(body.category, 'Category', { max: 30 }) || 'Shop',
    emoji: str(body.emoji, 'Picture', { max: 16 }) || '🛍️',
    price: int(body.price, 'MRP', { min: 1, max: 1e7 }),
    gstRate: num(body.gstRate ?? 0, 'GST %', { max: 40 }),
    hsn,
    barcode: str(body.barcode, 'Barcode', { max: 40 }),
    minQty: num(body.minQty ?? 0, 'Alert level'),
    cost: num(body.cost ?? 0, 'Cost'),
    expiry: body.expiry ? date(body.expiry, 'Expiry date') : null,
    supplierId: body.supplierId ? int(body.supplierId, 'Supplier', { min: 1 }) : null,
  };
}

async function check(q, p, exceptId = 0) {
  if (p.supplierId && !(await q('SELECT 1 FROM suppliers WHERE id = $1', [p.supplierId])).length) {
    throw bad('Supplier not found');
  }
  if (!p.barcode) return;
  const [other] = await q('SELECT name FROM dishes WHERE barcode = $1 AND active AND id <> $2', [p.barcode, exceptId]);
  if (other) throw new HttpError(409, `That barcode already belongs to ${other.name}`);
}

// The stock item and the thing on the till are made together. Call inside a transaction.
async function createProduct(q, p, { unit, qty, day }) {
  const [item] = await q(
    `INSERT INTO items (name, unit, qty, min_qty, cost, expiry, supplier_id, retail)
     VALUES ($1,$2,$3,$4,$5,$6,$7,TRUE) RETURNING id`,
    [p.name, unit, qty, p.minQty, p.cost, p.expiry, p.supplierId]
  );
  if (qty > 0) {
    await q(`INSERT INTO stock_moves (item_id, kind, qty, value, day) VALUES ($1,'open',$2,$3,$4)`, [
      item.id, qty, Math.round(qty * p.cost), day,
    ]);
  }
  const [dish] = await q(
    `INSERT INTO dishes (kind, name, category, emoji, price, gst_rate, hsn, barcode, unit, item_id)
     VALUES ('packaged',$1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [p.name, p.category, p.emoji, p.price, p.gstRate, p.hsn, p.barcode, unit, item.id]
  );
  await q('INSERT INTO recipes (dish_id, item_id, qty) VALUES ($1, $2, 1)', [dish.id, item.id]);
  return dish.id;
}

module.exports = ({ api, db, allow }) => {
  api.get('/products', allow('owner', 'cashier'), async (req, res) => {
    res.json(
      await db.query(
        `SELECT d.id, d.name, d.category, d.emoji, d.price, d.gst_rate AS "gstRate", d.hsn, d.barcode, d.unit,
                d.available, i.id AS "itemId", i.qty AS stock, i.min_qty AS "minQty", i.cost, i.expiry,
                i.supplier_id AS "supplierId"
         FROM dishes d JOIN items i ON i.id = d.item_id
         WHERE d.active AND d.kind = 'packaged' ORDER BY d.category, d.name`
      )
    );
  });

  api.post('/products', allow('owner'), async (req, res) => {
    const p = parseProduct(req.body);
    const unit = oneOf(req.body.unit || 'pcs', 'unit', ['pcs', 'kg']);
    const qty = num(req.body.qty ?? 0, 'Quantity');
    const day = todayIn((await getSettings(db.query)).timezone);
    const id = await db.tx(async (q) => {
      await check(q, p);
      return createProduct(q, p, { unit, qty, day });
    });
    res.status(201).json({ id });
  });

  api.put('/products/:id', allow('owner'), async (req, res) => {
    const p = parseProduct(req.body);
    const id = idOf(req);
    const active = req.body.active !== false;
    await db.tx(async (q) => {
      const [dish] = await q(`SELECT item_id FROM dishes WHERE id = $1 AND kind = 'packaged' AND active FOR UPDATE`, [id]);
      if (!dish) throw new HttpError(404, 'Product not found');
      await check(q, p, id);
      await q(
        `UPDATE dishes SET name=$1, category=$2, emoji=$3, price=$4, gst_rate=$5, hsn=$6, barcode=$7, active=$8 WHERE id=$9`,
        [p.name, p.category, p.emoji, p.price, p.gstRate, p.hsn, p.barcode, active, id]
      );
      await q('UPDATE items SET name=$1, min_qty=$2, cost=$3, expiry=$4, supplier_id=$5, active=$6 WHERE id=$7', [
        p.name, p.minQty, p.cost, p.expiry, p.supplierId, active, dish.item_id,
      ]);
    });
    res.json({ ok: true });
  });
};

module.exports.createProduct = createProduct;
