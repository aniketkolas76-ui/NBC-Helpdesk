const { DatabaseSync } = require('node:sqlite');
const path = require('path');

// On Render, SQLITE_PATH points at the mounted persistent disk (see render.yaml)
// so tickets survive deploys/restarts. Locally it falls back to a file next to this script.
const dbPath = process.env.SQLITE_PATH || path.join(__dirname, 'helpdesk.sqlite');
const raw = new DatabaseSync(dbPath);

raw.exec(`
CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,          -- app_id, e.g. "acme-crm"
  name TEXT NOT NULL,           -- display name, e.g. "Acme CRM"
  client_name TEXT,             -- which client this app belongs to
  api_key TEXT NOT NULL,        -- secret the widget/SDK sends
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tickets (
  id TEXT PRIMARY KEY,          -- ticket id, e.g. "TCK-000123"
  app_id TEXT NOT NULL,
  category TEXT NOT NULL,       -- Bug/Update | Change Request | Upgrade | New Service | Other
  message TEXT NOT NULL,
  contact_name TEXT,
  contact_email TEXT,
  page_url TEXT,
  app_version TEXT,
  device_info TEXT,
  status TEXT DEFAULT 'Open',   -- Open | In Progress | Resolved
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (app_id) REFERENCES apps(id)
);
`);

// Thin wrapper so the rest of the app can keep using a better-sqlite3-like API:
// db.prepare(sql).run(...params) / .get(...params) / .all(...params)
const db = {
  prepare(sql) {
    const stmt = raw.prepare(sql);
    return {
      run: (...params) => stmt.run(...params),
      get: (...params) => stmt.get(...params),
      all: (...params) => stmt.all(...params),
    };
  },
  exec: (sql) => raw.exec(sql),
};

module.exports = db;
