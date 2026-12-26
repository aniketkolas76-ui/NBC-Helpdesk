// Everything else: the "More" tiles, team, settings and the customer order link.
import {
  html, useState, useData, api, attempt, toast, whatsappLink, SOURCES, DIRECT_SOURCES,
  Button, Sheet, Chips, Field, Toggle, Badge, Loading,
} from '../ui.js';

const ROLES = {
  owner: { name: 'Owner', can: 'Everything, including money reports, menu, team and settings.' },
  counter: { name: 'Counter', can: 'Orders, payments, stock, expenses and closing the day.' },
  kitchen: { name: 'Kitchen', can: 'Kitchen screen, sold-out switches and logging waste. No bills, sales figures or customer details.' },
  cashier: { name: 'Cashier', can: 'Restaurant billing, payments, returns, tables, party orders, shop stock, expenses and closing the day.' },
  waiter: { name: 'Waiter', can: 'Tables only: take orders, send them to the kitchen and show the bill. No payments or discounts.' },
};

export function More({ me }) {
  const role = me.user.role;
  const owner = role === 'owner';
  const till = role === 'cashier';
  const tiles = [
    ['menu', '🍛', owner ? 'Menu' : 'Sold out', owner ? 'Dishes, prices, recipes' : 'Switch dishes on or off', role !== 'waiter'],
    ['products', '🛍️', 'Shop products', 'Packaged goods and barcodes', owner || till],
    ['parties', '🎉', 'Party orders', 'Quotes, advances, shopping list', owner || role === 'counter'],
    ['stock', '📦', 'Stock', 'Purchases and counts', till],
    ['money', '💰', 'Money', owner ? 'Reports, expenses, cash' : 'Expenses and day close', !['kitchen', 'waiter'].includes(role)],
    ['link', '🔗', 'Order link', 'QR code for customers', owner || role === 'counter'],
    ['team', '👥', 'Team', 'People and PINs', owner],
    ['settings', '⚙️', 'Settings', 'Business, GST, UPI', owner],
  ].filter((t) => t[4]);
  const signOut = async () => {
    await attempt(() => api('/logout', { method: 'POST' }));
    location.hash = '';
    window.dispatchEvent(new Event('signed-out'));
  };
  return html`
    <h1>More</h1>
    <div class="tiles">
      ${tiles.map(
        ([to, icon, name, about]) => html`<a class="card tile" key=${to} href="#/${to}">
          <span class="pic">${icon}</span><b>${name}</b><small>${about}</small>
        </a>`
      )}
    </div>
    <p class="muted">Signed in as ${me.user.name} (${ROLES[role].name}).</p>
    <${Button} class="huge" onClick=${signOut}>Sign out / switch person<//>
    <p class="muted">Tip: in your browser menu choose “Add to Home screen” to open this like an app.</p>
  `;
}

function PersonSheet({ person, onClose, reload }) {
  const [name, setName] = useState(person.name || '');
  const [role, setRole] = useState(person.role || 'counter');
  const [pin, setPin] = useState('');
  const [active, setActive] = useState(person.active !== false);
  const save = async () => {
    if (!name.trim()) return toast('Enter a name', { kind: 'error' });
    if ((!person.id || pin) && !/^\d{6}$/.test(pin)) return toast('PIN must be 6 digits', { kind: 'error' });
    const body = { name, role, active, pin: pin || undefined };
    const work = person.id
      ? () => api(`/users/${person.id}`, { method: 'PUT', body })
      : () => api('/users', { method: 'POST', body });
    if (await attempt(work, 'Saved')) {
      await reload();
      onClose();
    }
  };
  return html`<${Sheet} title=${person.id ? person.name : 'Add a person'} onClose=${onClose}>
    <${Field} label="Name"><input value=${name} maxlength="40" onInput=${(e) => setName(e.target.value)} /><//>
    <p class="label">Role</p>
    <${Chips} label="Role" value=${role} onChange=${setRole} options=${Object.entries(ROLES).map(([value, r]) => ({ value, label: r.name }))} />
    <p class="muted">${ROLES[role].can}</p>
    <${Field} label=${person.id ? 'New PIN (leave empty to keep)' : 'PIN (6 digits)'}>
      <input type="password" inputmode="numeric" autocomplete="new-password" maxlength="6" value=${pin} onInput=${(e) => setPin(e.target.value.replace(/\D/g, ''))} />
    <//>
    ${person.id && html`<${Toggle} on=${active} onChange=${setActive} label=${active ? 'Can sign in' : 'Sign-in blocked'} />`}
    <${Button} class="primary huge" onClick=${save}>Save<//>
  <//>`;
}

export function Team() {
  const { data, error, reload } = useData('/users');
  const [editing, setEditing] = useState(null);
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;
  return html`
    <div class="title-row">
      <h1>Team</h1>
      <${Button} class="primary" onClick=${() => setEditing({})}>＋ Person<//>
    </div>
    <ul class="rows">
      ${data.map(
        (u) => html`<li key=${u.id} class=${u.active ? '' : 'off'}><button type="button" class="row-main" onClick=${() => setEditing(u)}>
          <span class="grow"><b>${u.name}</b><span><${Badge} tone="blue">${ROLES[u.role].name}<//> ${!u.active && html`<${Badge}>Blocked<//>`}</span></span>
          <i aria-hidden="true">›</i>
        </button></li>`
      )}
    </ul>
    ${editing && html`<${PersonSheet} person=${editing} reload=${reload} onClose=${() => setEditing(null)} />`}
  `;
}

function SettingsForm({ initial, onSaved }) {
  const [form, setForm] = useState(initial);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const flag = (key) => (value) => setForm({ ...form, [key]: value });
  const setSource = (source, key, value) =>
    setForm({ ...form, sources: { ...form.sources, [source]: { ...form.sources[source], [key]: value } } });

  const save = async () => {
    const body = {
      ...form,
      taxRate: Number(form.taxRate || 0),
      lateAmber: Number(form.lateAmber),
      lateRed: Number(form.lateRed),
      sources: Object.fromEntries(
        Object.entries(form.sources).map(([k, s]) => [k, { commission: Number(s.commission || 0), charge: s.charge }])
      ),
    };
    if (await attempt(() => api('/settings', { method: 'PUT', body }), 'Settings saved')) await onSaved();
  };
  const input = (label, key, extra = {}) =>
    html`<${Field} label=${label}><input value=${form[key]} onInput=${set(key)} ...${extra} /><//>`;

  return html`
    <section class="card">
      <h3>Your business (shown on bills)</h3>
      ${input('Name', 'businessName', { maxlength: 60 })}
      ${input('Address', 'address', { maxlength: 200 })}
      ${input('Phone', 'phone', { type: 'tel', maxlength: 20 })}
      <div class="two">
        ${input('GSTIN', 'gstin', { maxlength: 20 })}
        ${input('FSSAI licence no.', 'fssai', { maxlength: 20 })}
      </div>
    </section>
    <section class="card">
      <h3>Payments and GST</h3>
      ${input('Your UPI ID (for payment QR codes)', 'upiId', { placeholder: 'name@bank', autocapitalize: 'off' })}
      ${input('GST % (0 if not registered)', 'taxRate', { type: 'number', min: 0, max: 40, step: 'any' })}
      <${Toggle} on=${form.taxIncluded} onChange=${flag('taxIncluded')} label="Menu prices already include GST" />
      <p class="muted">Applies to food. Shop products have their own GST, included in the MRP.</p>
      <p class="label">Bill printer paper</p>
      <${Chips} label="Bill printer paper" value=${Number(form.receiptWidth)} onChange=${flag('receiptWidth')}
        options=${[{ value: 80, label: '80 mm (wide)' }, { value: 58, label: '58 mm (narrow)' }]} />
    </section>
    <section class="card">
      <h3>Where orders come from</h3>
      <p class="muted">Set the commission from your delivery app contract. Delivery apps usually collect GST themselves; check with your accountant.</p>
      ${DIRECT_SOURCES.map(
        (key) => html`<div class="source-row" key=${key}>
          <b>${SOURCES[key].name}</b>
          <label>Commission %
            <input type="number" min="0" max="60" step="any" value=${form.sources[key].commission} onInput=${(e) => setSource(key, 'commission', e.target.value)} />
          </label>
          <${Toggle} on=${form.sources[key].charge} onChange=${(v) => setSource(key, 'charge', v)} label="Add GST" />
        </div>`
      )}
    </section>
    <section class="card">
      <h3>Kitchen timers</h3>
      <div class="two">
        ${input('Turn amber after (minutes)', 'lateAmber', { type: 'number', min: 1 })}
        ${input('Turn red after (minutes)', 'lateRed', { type: 'number', min: 2 })}
      </div>
    </section>
    <section class="card">
      <h3>Online ordering</h3>
      <${Toggle} on=${form.onlineOrdering} onChange=${flag('onlineOrdering')} label="Customers can order from your link" />
      <p class="muted">Each online order waits until someone taps Accept.</p>
    </section>
    <${Button} class="primary huge" onClick=${save}>Save settings<//>
  `;
}

export function Settings({ reloadMe }) {
  const { data, error, reload } = useData('/settings');
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;
  return html`<h1>Settings</h1><${SettingsForm} initial=${data.settings} onSaved=${reloadMe} />`;
}

export function OrderLink({ me }) {
  const { data, error, reload } = useData('/link');
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(data.url);
      toast('Link copied');
    } catch {
      toast('Press and hold the link to copy it', { kind: 'error' });
    }
  };
  const turnOn = async () => {
    if (await attempt(() => api('/settings', { method: 'PUT', body: { onlineOrdering: true } }), 'Online ordering is on')) {
      await reload();
    }
  };
  return html`
    <h1>Order link</h1>
    ${!data.enabled &&
    html`<p class="banner">Online ordering is switched off, so this link shows a “closed” message.
      ${me.user.role === 'owner' && html` <${Button} class="primary" onClick=${turnOn}>Turn it on<//>`}</p>`}
    <section class="card center">
      <p>Customers scan this to order directly from you, with no commission.</p>
      <img src=${data.qr} alt="QR code for the order page" width="240" height="240" />
      <p class="url">${data.url}</p>
      <div class="row center">
        <${Button} onClick=${copy}>Copy link<//>
        <a class="btn green" target="_blank" rel="noopener" href=${whatsappLink('', `Order from ${me.settings.businessName}: ${data.url}`)}>💬 Share</a>
        <a class="btn" target="_blank" rel="noopener" href=${data.url}>Open</a>
        <${Button} onClick=${() => window.print()}>🖨️ Print<//>
      </div>
    </section>
  `;
}
