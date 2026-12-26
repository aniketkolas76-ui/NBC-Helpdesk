// Sign in, team members, business settings and the order link.
const { HttpError, bad, str, int, oneOf } = require('../util');
const { SOURCES, getSettings, saveSettings, parseSettings } = require('../settings');
const { checkPinFormat, hashPin, findUserByPin, createUser, startSession, endSession, limiter } = require('../auth');
const { qrDataUrl } = require('../qr');

const ROLES = ['owner', 'counter', 'kitchen', 'cashier', 'waiter'];

module.exports = ({ api, db, config, allow }) => {
  const perDevice = limiter(5, 5 * 60e3);
  const everyone = limiter(30, 15 * 60e3);

  // What the sign-in screen may show before anyone is signed in.
  api.get('/config', async (req, res) => {
    const s = await getSettings(db.query);
    res.json({ businessName: s.businessName, demo: Boolean(config.demo), demoPins: config.demoPins || null });
  });

  api.post('/login', async (req, res) => {
    const message = 'Too many wrong PINs. Wait a few minutes and try again.';
    perDevice.check(req.ip, message);
    everyone.check('all', message);
    const pin = String(req.body.pin || '');
    if (!/^\d{6}$/.test(pin)) throw bad('PIN must be 6 digits');
    // Count the attempt first so parallel guesses cannot slip past the limit.
    perDevice.hit(req.ip);
    everyone.hit('all');
    const user = await findUserByPin(db.query, pin);
    if (!user) throw new HttpError(401, 'Wrong PIN');
    perDevice.undo(req.ip);
    everyone.undo('all');
    await startSession(db.query, req, res, user.id);
    res.json({ user: { id: user.id, name: user.name, role: user.role } });
  });

  api.post('/logout', async (req, res) => {
    await endSession(db.query, req, res);
    res.json({ ok: true });
  });

  api.get('/me', allow(), async (req, res) => {
    const { sources, ...s } = await getSettings(db.query);
    const chargeTax = Object.fromEntries(Object.entries(sources).map(([k, v]) => [k, v.charge]));
    res.json({ user: req.user, settings: { ...s, chargeTax } });
  });

  api.get('/users', allow('owner'), async (req, res) => {
    res.json(await db.query('SELECT id, name, role, active FROM users ORDER BY active DESC, id'));
  });

  api.post('/users', allow('owner'), async (req, res) => {
    const name = str(req.body.name, 'Name', { max: 40, required: true });
    const role = oneOf(req.body.role, 'role', ROLES);
    const pin = checkPinFormat(req.body.pin, { strict: !config.demo });
    if (await findUserByPin(db.query, pin)) throw new HttpError(409, 'Pick a different PIN');
    res.status(201).json(await createUser(db.query, { name, role, pin }));
  });

  api.put('/users/:id', allow('owner'), async (req, res) => {
    const id = int(Number(req.params.id), 'Id', { min: 1 });
    const name = str(req.body.name, 'Name', { max: 40, required: true });
    const role = oneOf(req.body.role, 'role', ROLES);
    const active = req.body.active !== false;
    const pin = req.body.pin ? checkPinFormat(req.body.pin, { strict: !config.demo }) : null;
    if (pin) {
      const other = await findUserByPin(db.query, pin);
      if (other && other.id !== id) throw new HttpError(409, 'Pick a different PIN');
    }
    const secret = pin ? await hashPin(pin) : null;
    await db.tx(async (q) => {
      const owners = await q(`SELECT id FROM users WHERE role = 'owner' AND active FOR UPDATE`);
      const [user] = await q('SELECT * FROM users WHERE id = $1', [id]);
      if (!user) throw new HttpError(404, 'Person not found');
      const lastOwner = user.role === 'owner' && user.active && owners.length === 1;
      if (lastOwner && (role !== 'owner' || !active)) throw bad('Keep at least one owner');
      await q('UPDATE users SET name = $1, role = $2, active = $3 WHERE id = $4', [name, role, active, id]);
      if (secret) {
        await q('UPDATE users SET pin_salt = $1, pin_hash = $2 WHERE id = $3', [secret.salt, secret.hash, id]);
        if (id !== req.user.id) await q('DELETE FROM sessions WHERE user_id = $1', [id]);
      }
    });
    res.json({ ok: true });
  });

  api.get('/settings', allow('owner'), async (req, res) => {
    res.json({ settings: await getSettings(db.query), sourceNames: SOURCES });
  });

  api.put('/settings', allow('owner'), async (req, res) => {
    const next = parseSettings(req.body, await getSettings(db.query));
    await saveSettings(db.query, next);
    res.json({ ok: true });
  });

  api.get('/link', allow('owner', 'counter'), async (req, res) => {
    const base = config.publicUrl || `${req.protocol}://${req.get('host')}`;
    const url = `${base.replace(/\/$/, '')}/order`;
    const s = await getSettings(db.query);
    res.json({ url, qr: await qrDataUrl(url), enabled: s.onlineOrdering });
  });
};
