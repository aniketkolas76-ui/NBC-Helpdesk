const { qrDataUrl } = require('./qr');

// A standard UPI payment link: the money goes straight to the kitchen's UPI ID.
// No gateway and no fee, so staff confirm the payment on their own UPI app.
// `order` needs a total and either an order number or a short note.
async function upiFor(settings, order) {
  if (!settings.upiId || order.total <= 0) return null;
  const link =
    `upi://pay?pa=${settings.upiId}&pn=${encodeURIComponent(settings.businessName)}` +
    `&am=${(order.total / 100).toFixed(2)}&cu=INR&tn=${encodeURIComponent(order.note && !order.number ? order.note : `Order ${order.number}`)}`;
  return { id: settings.upiId, link, qr: await qrDataUrl(link) };
}

module.exports = { upiFor };
