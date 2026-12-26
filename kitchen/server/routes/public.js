// The customer's own-order page. No sign-in, so everything here is rate limited,
// priced on the server, and waits for the counter to accept it.
const crypto = require('node:crypto');
const { HttpError, str, phone } = require('../util');
const { getSettings } = require('../settings');
const { createOrder } = require('../orders');
const { limiter } = require('../auth');
const { upiFor } = require('../upi');

const MAX_WAITING = 30;

module.exports = ({ api, db }) => {
  const perDevice = limiter(5, 10 * 60e3);
  const everyone = limiter(60, 10 * 60e3);

  async function openSettings() {
    const s = await getSettings(db.query);
    if (!s.onlineOrdering) throw new HttpError(404, 'Online ordering is switched off right now');
    return s;
  }

  api.get('/public/menu', async (req, res) => {
    const s = await openSettings();
    const brands = await db.query('SELECT id, name, emoji FROM brands WHERE active AND in_delivery ORDER BY id');
    const dishes = await db.query(
      `SELECT d.id, d.brand_id AS "brandId", d.name, d.category, d.price, d.diet, d.emoji, d.available
       FROM dishes d JOIN brands b ON b.id = d.brand_id WHERE d.active AND b.active AND b.in_delivery ORDER BY d.category, d.name`
    );
    res.json({
      business: { name: s.businessName, address: s.address, phone: s.phone, fssai: s.fssai },
      taxRate: s.sources.online.charge ? s.taxRate : 0,
      taxIncluded: s.taxIncluded,
      brands,
      dishes,
    });
  });

  api.post('/public/orders', async (req, res) => {
    const s = await openSettings();
    const busy = 'Too many orders just now. Please call the kitchen.';
    perDevice.check(req.ip, busy);
    everyone.check('all', busy);
    const input = {
      source: 'online',
      status: 'pending',
      lines: req.body.lines,
      customerName: str(req.body.name, 'Name', { max: 60, required: true }),
      customerPhone: phone(req.body.phone, { required: true }),
      customerAddress: str(req.body.address, 'Address', { max: 250 }),
      note: str(req.body.note, 'Note', { max: 200 }),
      trackToken: crypto.randomBytes(18).toString('base64url'),
    };
    perDevice.hit(req.ip);
    everyone.hit('all');
    const order = await db.tx(async (q) => {
      const [{ n }] = await q(`SELECT COUNT(*) AS n FROM orders WHERE status = 'pending'`);
      if (n >= MAX_WAITING) throw new HttpError(429, busy);
      return createOrder(q, s, input);
    });
    res.status(201).json({ token: order.track_token });
  });

  api.get('/public/orders/:token', async (req, res) => {
    const token = String(req.params.token);
    const [order] = await db.query('SELECT * FROM orders WHERE track_token = $1', [token]);
    if (!order) throw new HttpError(404, 'Order not found');
    const s = await getSettings(db.query);
    const lines = await db.query('SELECT name, qty, price FROM order_lines WHERE order_id = $1 ORDER BY id', [order.id]);
    const payable = !order.payment && order.status !== 'cancelled';
    res.json({
      number: order.number,
      status: order.status,
      subtotal: order.subtotal,
      tax: order.tax,
      total: order.total,
      paid: Boolean(order.payment),
      lines,
      businessPhone: s.phone,
      upi: payable ? await upiFor(s, order) : null,
    });
  });
};
