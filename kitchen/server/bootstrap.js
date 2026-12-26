// First-run setup: creates the owner, or fills the demo with sample data.
const { createUser, checkPinFormat, hashPin } = require('./auth');
const { DEFAULTS, saveSettings } = require('./settings');
const { seedDemo } = require('./seed');
const { seedOutlet, needsOutletSample } = require('./seed-outlet');

const DEMO_PINS = [
  { role: 'Owner', pin: '111111' },
  { role: 'Counter', pin: '222222' },
  { role: 'Kitchen', pin: '333333' },
  { role: 'Cashier', pin: '444444' },
  { role: 'Waiter', pin: '555555' },
];

async function bootstrap(db, { demo, env = {} }) {
  const [{ n }] = await db.query('SELECT COUNT(*) AS n FROM users');
  if (n === 0) {
    if (demo) {
      for (const { role, pin } of DEMO_PINS) await createUser(db.query, { name: role, role: role.toLowerCase(), pin });
      await seedDemo(db);
      return;
    }
    if (!env.OWNER_PIN) throw new Error('First run: set OWNER_PIN to a 6-digit number only you know.');
    checkPinFormat(env.OWNER_PIN);
    // All or nothing, so a start that fails halfway can simply be retried.
    await db.tx(async (q) => {
      await createUser(q, { name: 'Owner', role: 'owner', pin: env.OWNER_PIN });
      // SAMPLE_DATA=1 fills an empty install with made-up data to look around, behind your own PIN.
      if (env.SAMPLE_DATA === '1') return seedDemo({ query: q, tx: (fn) => fn(q) });
      await saveSettings(q, DEFAULTS);
      await q(`INSERT INTO brands (name, emoji) VALUES ('My Kitchen', '🍽️')`);
    });
    return;
  }
  // A sample install made before the restaurant screens existed gets examples for them too.
  if (env.SAMPLE_DATA === '1') {
    await db.tx(async (q) => {
      if (await needsOutletSample(q)) await seedOutlet({ query: q, tx: (fn) => fn(q) });
    });
  }
  // Forgotten PIN: set RESET_OWNER_PIN, restart, sign in, then remove the variable.
  if (env.RESET_OWNER_PIN) {
    checkPinFormat(env.RESET_OWNER_PIN);
    const [owner] = await db.query(`SELECT id FROM users WHERE role = 'owner' AND active ORDER BY id LIMIT 1`);
    const { salt, hash } = await hashPin(env.RESET_OWNER_PIN);
    await db.query('UPDATE users SET pin_salt = $1, pin_hash = $2 WHERE id = $3', [salt, hash, owner.id]);
    await db.query('DELETE FROM sessions WHERE user_id = $1', [owner.id]);
    console.log('Owner PIN was reset. Remove RESET_OWNER_PIN now.');
  }
}

module.exports = { bootstrap, DEMO_PINS };
