const path = require('node:path');
const { openDb, migrate } = require('./db');
const { createApp } = require('./app');
const { bootstrap, DEMO_PINS } = require('./bootstrap');

async function main() {
  try {
    process.loadEnvFile(path.join(__dirname, '..', '.env'));
  } catch {
    // No .env file: use the real environment.
  }
  const env = process.env;
  const demo = process.argv.includes('--demo');
  if (!demo && !env.DATABASE_URL && !env.DB_DIR) {
    console.error('Set DATABASE_URL (Postgres) or DB_DIR (a folder), or try the sample app with: npm run demo');
    process.exit(1);
  }

  // The demo always runs in memory, so it can never touch real data.
  const db = await openDb(demo ? {} : { url: env.DATABASE_URL, dir: env.DB_DIR });
  await migrate(db);
  await bootstrap(db, { demo, env });

  const app = createApp({
    db,
    config: {
      demo,
      demoPins: demo ? DEMO_PINS : null,
      publicUrl: env.PUBLIC_URL,
      trustProxy: Number(env.TRUST_PROXY ?? (env.RENDER ? 1 : 0)) || 0,
    },
  });
  const port = Number(env.PORT) || 4100;
  const server = app.listen(port, env.HOST || '0.0.0.0', (err) => {
    if (err) throw err;
    console.log(`Kitchen app: http://localhost:${port}`);
    if (demo) console.log(`Demo mode with sample data. PINs: ${DEMO_PINS.map((d) => `${d.role} ${d.pin}`).join(', ')}`);
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, async () => {
      server.close();
      server.closeAllConnections();
      await db.close().catch(() => {});
      process.exit(0);
    });
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
