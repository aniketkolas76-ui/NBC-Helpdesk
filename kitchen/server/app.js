const path = require('node:path');
const fs = require('node:fs');
const express = require('express');
const { HttpError } = require('./util');
const { makeAllow } = require('./auth');

const PUBLIC = path.join(__dirname, '..', 'public');
const MODULES = path.join(__dirname, '..', 'node_modules');

// The three small front-end libraries are served straight from node_modules (no build step).
function vendorFiles() {
  const read = (file) => fs.readFileSync(path.join(MODULES, file), 'utf8').replace(/\/\/# sourceMappingURL=.*$/m, '');
  return {
    'preact.js': read('preact/dist/preact.module.js'),
    'hooks.js': read('preact/hooks/dist/hooks.module.js').replace('from"preact"', 'from"./preact.js"'),
    'htm.js': read('htm/dist/htm.module.js'),
  };
}

function createApp({ db, config = {} }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);

  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
    });
    next();
  });

  const vendor = vendorFiles();
  app.get('/vendor/:file', (req, res, next) => {
    if (!Object.hasOwn(vendor, req.params.file)) return next();
    res.type('text/javascript').send(vendor[req.params.file]);
  });
  app.get('/order', (req, res) => res.sendFile(path.join(PUBLIC, 'order.html')));
  app.use(express.static(PUBLIC));
  app.get('/health', (req, res) => res.json({ ok: true }));

  const api = express.Router();
  api.use(express.json({ limit: '100kb' }));
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Changes must be sent as JSON, which other websites cannot do with a plain form.
    if (req.method !== 'GET' && req.headers['content-type'] && !req.is('application/json')) {
      throw new HttpError(415, 'Send JSON');
    }
    if (!req.body) req.body = {};
    next();
  });

  const ctx = { api, db, config, allow: makeAllow(db) };
  require('./routes/account')(ctx);
  require('./routes/orders')(ctx);
  require('./routes/menu')(ctx);
  require('./routes/stock')(ctx);
  require('./routes/money')(ctx);
  require('./routes/public')(ctx);
  require('./routes/pos')(ctx);
  require('./routes/products')(ctx);
  require('./routes/parties')(ctx);

  api.use((req, res) => res.status(404).json({ error: 'Not found' }));
  app.use('/api', api);

  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    if (res.headersSent) return next(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong. Please try again.' : err.message });
  });
  return app;
}

module.exports = { createApp };
