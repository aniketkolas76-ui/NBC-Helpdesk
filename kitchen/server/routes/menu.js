// Brands, dishes and recipes.
const { HttpError, bad, str, num, int, oneOf } = require('../util');

const idOf = (req) => int(Number(req.params.id), 'Id', { min: 1 });

function parseDish(body) {
  return {
    brandId: int(body.brandId, 'Brand', { min: 1 }),
    name: str(body.name, 'Dish name', { max: 60, required: true }),
    category: str(body.category, 'Category', { max: 30 }) || 'Main',
    price: int(body.price, 'Price', { max: 1e7 }),
    outletPrice:
      body.outletPrice === undefined || body.outletPrice === null || body.outletPrice === ''
        ? null
        : int(body.outletPrice, 'Restaurant price', { max: 1e7 }),
    diet: oneOf(body.diet, 'food type', ['veg', 'nonveg', 'egg']),
    emoji: str(body.emoji, 'Picture', { max: 16 }) || '🍛',
    active: body.active !== false,
  };
}

async function saveRecipe(q, dishId, recipe) {
  if (!Array.isArray(recipe)) return;
  if (recipe.length > 40) throw bad('Too many ingredients');
  await q('DELETE FROM recipes WHERE dish_id = $1', [dishId]);
  const seen = new Set();
  for (const row of recipe) {
    const itemId = int(row?.itemId, 'Ingredient', { min: 1 });
    if (seen.has(itemId)) throw bad('An ingredient is listed twice');
    seen.add(itemId);
    const qty = num(row.qty, 'Ingredient amount', { min: 0.0001, max: 100000 });
    const [item] = await q('SELECT id FROM items WHERE id = $1 AND active', [itemId]);
    if (!item) throw bad('An ingredient is no longer in stock list');
    await q('INSERT INTO recipes (dish_id, item_id, qty) VALUES ($1, $2, $3)', [dishId, itemId, qty]);
  }
}

module.exports = ({ api, db, allow }) => {
  api.get('/menu', allow(), async (req, res) => {
    const owner = req.user.role === 'owner';
    const brands = await db.query(
      'SELECT id, name, emoji, in_restaurant AS "inRestaurant", in_delivery AS "inDelivery" FROM brands WHERE active ORDER BY id'
    );
    const dishes = await db.query(
      `SELECT d.id, d.brand_id AS "brandId", d.name, d.category, d.price, d.outlet_price AS "outletPrice", d.diet, d.emoji, d.available
       FROM dishes d JOIN brands b ON b.id = d.brand_id WHERE d.active AND b.active ORDER BY d.category, d.name`
    );
    if (owner) {
      const recipes = await db.query(
        'SELECT r.dish_id, r.item_id, r.qty, i.cost FROM recipes r JOIN items i ON i.id = r.item_id ORDER BY i.name'
      );
      for (const dish of dishes) {
        const rows = recipes.filter((r) => r.dish_id === dish.id);
        dish.recipe = rows.map((r) => ({ itemId: r.item_id, qty: r.qty }));
        dish.cost = Math.round(rows.reduce((sum, r) => sum + r.qty * r.cost, 0));
      }
    }
    res.json({ brands, dishes });
  });

  api.post('/brands', allow('owner'), async (req, res) => {
    const name = str(req.body.name, 'Brand name', { max: 40, required: true });
    const emoji = str(req.body.emoji, 'Picture', { max: 16 }) || '🍽️';
    const [row] = await db.query(
      'INSERT INTO brands (name, emoji, in_restaurant, in_delivery) VALUES ($1, $2, $3, $4) RETURNING id',
      [name, emoji, req.body.inRestaurant !== false, req.body.inDelivery !== false]
    );
    res.status(201).json(row);
  });

  api.put('/brands/:id', allow('owner'), async (req, res) => {
    const name = str(req.body.name, 'Brand name', { max: 40, required: true });
    const emoji = str(req.body.emoji, 'Picture', { max: 16 }) || '🍽️';
    const rows = await db.query(
      `UPDATE brands SET name = $1, emoji = $2, active = $3, in_restaurant = COALESCE($4, in_restaurant),
         in_delivery = COALESCE($5, in_delivery) WHERE id = $6 RETURNING id`,
      [
        name,
        emoji,
        req.body.active !== false,
        req.body.inRestaurant === undefined ? null : Boolean(req.body.inRestaurant),
        req.body.inDelivery === undefined ? null : Boolean(req.body.inDelivery),
        idOf(req),
      ]
    );
    if (!rows.length) throw new HttpError(404, 'Brand not found');
    res.json({ ok: true });
  });

  api.post('/dishes', allow('owner'), async (req, res) => {
    const d = parseDish(req.body);
    const id = await db.tx(async (q) => {
      const [brand] = await q('SELECT id FROM brands WHERE id = $1', [d.brandId]);
      if (!brand) throw bad('Choose a brand');
      const [row] = await q(
        `INSERT INTO dishes (brand_id, name, category, price, diet, emoji, active, outlet_price)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [d.brandId, d.name, d.category, d.price, d.diet, d.emoji, d.active, d.outletPrice]
      );
      await saveRecipe(q, row.id, req.body.recipe);
      return row.id;
    });
    res.status(201).json({ id });
  });

  api.put('/dishes/:id', allow('owner'), async (req, res) => {
    const d = parseDish(req.body);
    const id = idOf(req);
    await db.tx(async (q) => {
      const [brand] = await q('SELECT id FROM brands WHERE id = $1', [d.brandId]);
      if (!brand) throw bad('Choose a brand');
      const rows = await q(
        `UPDATE dishes SET brand_id=$1, name=$2, category=$3, price=$4, diet=$5, emoji=$6, active=$7, outlet_price=$8
         WHERE id=$9 AND kind = 'food' RETURNING id`,
        [d.brandId, d.name, d.category, d.price, d.diet, d.emoji, d.active, d.outletPrice, id]
      );
      if (!rows.length) throw new HttpError(404, 'Dish not found');
      await saveRecipe(q, id, req.body.recipe);
    });
    res.json({ ok: true });
  });

  api.patch('/dishes/:id/available', allow('owner', 'counter', 'kitchen', 'cashier'), async (req, res) => {
    const rows = await db.query('UPDATE dishes SET available = $1 WHERE id = $2 RETURNING id', [
      Boolean(req.body.available),
      idOf(req),
    ]);
    if (!rows.length) throw new HttpError(404, 'Dish not found');
    res.json({ ok: true });
  });
};
