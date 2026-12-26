const { bad, str, num, int, oneOf } = require('./util');

const SOURCES = {
  walkin: 'Walk-in',
  phone: 'Phone',
  whatsapp: 'WhatsApp',
  swiggy: 'Swiggy',
  zomato: 'Zomato',
  online: 'Online',
  dinein: 'Dine-in',
  takeaway: 'Takeaway',
  party: 'Party order',
};
const APP_SOURCES = ['swiggy', 'zomato']; // the delivery app collects the money

// charge: whether we add GST. Delivery apps collect and pay it themselves for
// restaurant orders, so it is off for them by default (confirm with your accountant).
const DEFAULTS = {
  businessName: 'My Kitchen',
  address: '',
  phone: '',
  gstin: '',
  fssai: '',
  upiId: '',
  taxRate: 0,
  taxIncluded: false,
  lateAmber: 15,
  lateRed: 25,
  timezone: 'Asia/Kolkata',
  onlineOrdering: false,
  receiptWidth: 80,
  sources: {
    walkin: { commission: 0, charge: true },
    phone: { commission: 0, charge: true },
    whatsapp: { commission: 0, charge: true },
    swiggy: { commission: 0, charge: false },
    zomato: { commission: 0, charge: false },
    online: { commission: 0, charge: true },
    dinein: { commission: 0, charge: true },
    takeaway: { commission: 0, charge: true },
    party: { commission: 0, charge: true },
  },
};

const UPI_ID = /^[\w.-]{2,}@[A-Za-z][\w.-]*$/;

async function getSettings(q) {
  const [row] = await q('SELECT data FROM settings WHERE id = 1');
  const data = row ? row.data : {};
  return { ...DEFAULTS, ...data, sources: { ...DEFAULTS.sources, ...(data.sources || {}) } };
}

async function saveSettings(q, data) {
  await q(
    'INSERT INTO settings (id, data) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data',
    [JSON.stringify(data)]
  );
}

function parseSettings(body, current) {
  const next = { ...current };
  const text = { businessName: 60, address: 200, phone: 20, gstin: 20, fssai: 20, upiId: 60 };
  for (const [key, max] of Object.entries(text)) {
    if (body[key] !== undefined) next[key] = str(body[key], key, { max, required: key === 'businessName' });
  }
  if (next.upiId && !UPI_ID.test(next.upiId)) throw bad('UPI ID should look like name@bank');
  if (body.taxRate !== undefined) next.taxRate = num(body.taxRate, 'GST %', { max: 40 });
  if (body.taxIncluded !== undefined) next.taxIncluded = Boolean(body.taxIncluded);
  if (body.onlineOrdering !== undefined) next.onlineOrdering = Boolean(body.onlineOrdering);
  if (body.receiptWidth !== undefined) next.receiptWidth = oneOf(Number(body.receiptWidth), 'receipt width', [58, 80]);
  if (body.lateAmber !== undefined) next.lateAmber = int(body.lateAmber, 'Amber minutes', { min: 1, max: 240 });
  if (body.lateRed !== undefined) next.lateRed = int(body.lateRed, 'Red minutes', { min: 1, max: 480 });
  if (next.lateRed <= next.lateAmber) throw bad('Red minutes must be more than amber minutes');
  if (body.sources !== undefined) {
    next.sources = { ...current.sources };
    for (const key of Object.keys(SOURCES)) {
      const s = body.sources[key];
      if (!s) continue;
      next.sources[key] = {
        commission: num(s.commission, `${SOURCES[key]} commission`, { max: 60 }),
        charge: Boolean(s.charge),
      };
    }
  }
  return next;
}

module.exports = { SOURCES, APP_SOURCES, DEFAULTS, getSettings, saveSettings, parseSettings };
