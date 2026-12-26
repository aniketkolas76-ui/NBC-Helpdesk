const QRCode = require('qrcode');

const qrDataUrl = async (text) =>
  `data:image/svg+xml;utf8,${encodeURIComponent(await QRCode.toString(text, { type: 'svg', margin: 1 }))}`;

module.exports = { qrDataUrl };
