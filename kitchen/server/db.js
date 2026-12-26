// One small interface over two Postgres drivers:
//   query(sql, params) -> rows      tx(async (q) => ...)      exec(multiStatementSql)
// A connection URL uses a real Postgres server (e.g. Neon). Without one, an embedded
// Postgres (PGlite) runs inside this process: in a folder, or in memory for demos/tests.
const fs = require('node:fs');
const path = require('node:path');

const INT8 = 20;
const DATE = 1082;
const NUMERIC = 1700;
const asIs = (v) => v; // keep DATE as 'YYYY-MM-DD' so no time zone can shift it

async function openDb({ url, dir } = {}) {
  if (url) {
    const { Pool, types } = require('pg');
    types.setTypeParser(INT8, Number);
    types.setTypeParser(NUMERIC, Number);
    types.setTypeParser(DATE, asIs);
    const pool = new Pool({ connectionString: url, max: 5 });
    pool.on('error', (err) => console.error('[db]', err.message));
    const run = (client) => async (sql, params = []) => (await client.query(sql, params)).rows;
    return {
      query: run(pool),
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const q = run(client);
          q.exec = (sql) => client.query(sql); // several statements at once
          const result = await fn(q);
          await client.query('COMMIT');
          return result;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      },
      exec: (sql) => pool.query(sql),
      close: () => pool.end(),
    };
  }

  const { PGlite } = require('@electric-sql/pglite');
  if (dir) fs.mkdirSync(path.dirname(path.resolve(dir)), { recursive: true });
  // One options object: a separate second argument is ignored when there is no folder.
  const lite = new PGlite({
    dataDir: dir || undefined,
    parsers: { [INT8]: Number, [NUMERIC]: Number, [DATE]: asIs },
  });
  await lite.waitReady;
  const run = (client) => async (sql, params = []) => (await client.query(sql, params)).rows;
  return {
    query: run(lite),
    tx: (fn) =>
      lite.transaction((t) => {
        const q = run(t);
        q.exec = (sql) => t.exec(sql);
        return fn(q);
      }),
    exec: (sql) => lite.exec(sql),
    close: () => lite.close(),
  };
}

// schema.sql is the first version of the database. Each file in migrations/ is applied
// once, in order, inside one transaction, so an upgrade either happens fully or not at all.
async function migrate(db) {
  const read = (...parts) => fs.readFileSync(path.join(__dirname, ...parts), 'utf8');
  await db.exec(read('schema.sql'));
  await db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INT PRIMARY KEY)');
  const files = fs.readdirSync(path.join(__dirname, 'migrations')).sort();
  await db.tx(async (q) => {
    await q('SELECT pg_advisory_xact_lock(727201)'); // two servers starting at once take turns
    const [{ version }] = await q('SELECT COALESCE(MAX(version), 1) AS version FROM schema_version');
    for (const file of files) {
      const number = Number.parseInt(file, 10);
      if (number <= version) continue;
      await q.exec(read('migrations', file));
      await q('INSERT INTO schema_version (version) VALUES ($1)', [number]);
    }
  });
}

module.exports = { openDb, migrate };
