require('dotenv').config();
const path = require('path');
const express = require('express');
const cors = require('cors');
const { nanoid } = require('nanoid');
const db = require('./db');
const { sendTicketEmail, sendConfirmationEmail, notifySlack } = require('./notify');

const app = express();
app.use(express.json({ limit: '1mb' }));

// Serve the widget script + mobile webview page + admin dashboard from this
// same service, so one Render deploy is all you need.
app.use(express.static(path.join(__dirname, '..', 'widget')));
app.use('/dashboard', express.static(path.join(__dirname, '..', 'dashboard')));

const allowedOrigins = (process.env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim());
app.use(
  cors({
    origin: allowedOrigins.includes('*') ? true : allowedOrigins,
  })
);

function requireAdmin(req, res, next) {
  const token = req.headers['x-admin-token'];
  if (!process.env.ADMIN_TOKEN || token !== process.env.ADMIN_TOKEN) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

function nextTicketId() {
  const row = db.prepare('SELECT COUNT(*) AS n FROM tickets').get();
  return `TCK-${String(row.n + 1).padStart(6, '0')}`;
}

// --- Public: widget submits a ticket ---
app.post('/api/tickets', async (req, res) => {
  try {
    const { app_id, api_key, category, message, contact_name, contact_email, page_url, app_version, device_info } =
      req.body || {};

    if (!app_id || !api_key || !message) {
      return res.status(400).json({ error: 'app_id, api_key and message are required' });
    }

    const appRow = db.prepare('SELECT * FROM apps WHERE id = ?').get(app_id);
    if (!appRow || appRow.api_key !== api_key) {
      return res.status(401).json({ error: 'Invalid app_id or api_key' });
    }

    const id = nextTicketId();
    const cat = ['Bug/Update', 'Change Request', 'Upgrade', 'New Service', 'Other'].includes(category)
      ? category
      : 'Other';

    db.prepare(
      `INSERT INTO tickets (id, app_id, category, message, contact_name, contact_email, page_url, app_version, device_info)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, app_id, cat, message, contact_name || null, contact_email || null, page_url || null, app_version || null, device_info || null);

    const ticket = db.prepare('SELECT * FROM tickets WHERE id = ?').get(id);

    // Fire notifications without blocking the response too long
    Promise.allSettled([
      sendTicketEmail(ticket, appRow),
      sendConfirmationEmail(ticket, appRow),
      notifySlack(ticket, appRow),
    ]).then((results) => {
      results.forEach((r) => {
        if (r.status === 'rejected') console.error('[notify] failed:', r.reason);
      });
    });

    res.status(201).json({ ok: true, ticket_id: id });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Internal error' });
  }
});

// --- Admin: register a new client app ---
app.post('/api/admin/apps', requireAdmin, (req, res) => {
  const { id, name, client_name } = req.body || {};
  if (!id || !name) return res.status(400).json({ error: 'id and name are required' });
  const api_key = nanoid(32);
  try {
    db.prepare('INSERT INTO apps (id, name, client_name, api_key) VALUES (?, ?, ?, ?)').run(id, name, client_name || null, api_key);
    res.status(201).json({ id, name, client_name, api_key });
  } catch (err) {
    res.status(409).json({ error: 'app id already exists' });
  }
});

app.get('/api/admin/apps', requireAdmin, (req, res) => {
  res.json(db.prepare('SELECT id, name, client_name, created_at FROM apps ORDER BY created_at DESC').all());
});

// --- Admin: list / update tickets ---
app.get('/api/admin/tickets', requireAdmin, (req, res) => {
  const { status, app_id } = req.query;
  let sql = 'SELECT * FROM tickets WHERE 1=1';
  const params = [];
  if (status) { sql += ' AND status = ?'; params.push(status); }
  if (app_id) { sql += ' AND app_id = ?'; params.push(app_id); }
  sql += ' ORDER BY created_at DESC';
  res.json(db.prepare(sql).all(...params));
});

app.patch('/api/admin/tickets/:id', requireAdmin, (req, res) => {
  const { status } = req.body || {};
  if (!['Open', 'In Progress', 'Resolved'].includes(status)) {
    return res.status(400).json({ error: 'invalid status' });
  }
  db.prepare("UPDATE tickets SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, req.params.id);
  res.json({ ok: true });
});

app.get('/health', (req, res) => res.json({ ok: true }));

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`NBC Helpdesk API running on :${PORT}`));
