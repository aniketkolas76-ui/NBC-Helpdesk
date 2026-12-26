// Sign-in, navigation and the app frame.
import { html, render, useState, useEffect, useRef, api, useData, Toasts, toast, chime, go, Icon } from './ui.js';
import { Home } from './pages/home.js';
import { Orders, BillSheet } from './pages/orders.js';
import { NewOrder } from './pages/neworder.js';
import { Kitchen } from './pages/kitchen.js';
import { Stock } from './pages/stock.js';
import { Menu } from './pages/menu.js';
import { Money } from './pages/money.js';
import { More, Team, Settings, OrderLink } from './pages/more.js';
import { Floor, Bills } from './pages/pos.js';
import { Sale } from './pages/sale.js';
import { Products } from './pages/products.js';
import { Parties } from './pages/parties.js';

const PAGES = {
  home: Home,
  orders: Orders,
  new: NewOrder,
  kitchen: Kitchen,
  stock: Stock,
  menu: Menu,
  money: Money,
  more: More,
  team: Team,
  settings: Settings,
  link: OrderLink,
  pos: Floor,
  sale: Sale,
  bills: Bills,
  products: Products,
  parties: Parties,
};

const ACCESS = {
  owner: Object.keys(PAGES),
  counter: ['home', 'orders', 'new', 'kitchen', 'stock', 'menu', 'money', 'more', 'link', 'parties'],
  kitchen: ['kitchen', 'stock', 'menu', 'more'],
  cashier: ['pos', 'sale', 'bills', 'parties', 'kitchen', 'stock', 'menu', 'money', 'products', 'more'],
  waiter: ['pos', 'sale', 'more'],
};

const NAV = {
  owner: [['home', 'Home'], ['pos', 'Billing'], ['orders', 'Orders'], ['kitchen', 'Kitchen'], ['stock', 'Stock'], ['more', 'More']],
  counter: [['home', 'Home'], ['orders', 'Orders'], ['kitchen', 'Kitchen'], ['stock', 'Stock'], ['more', 'More']],
  kitchen: [['kitchen', 'Kitchen'], ['stock', 'Stock'], ['menu', 'Sold out'], ['more', 'More']],
  cashier: [['pos', 'Billing'], ['parties', 'Parties'], ['kitchen', 'Kitchen'], ['more', 'More']],
  waiter: [['pos', 'Tables'], ['more', 'More']],
};

// Which navigation button to light up on inner screens.
const PARENT = {
  new: 'orders', menu: 'more', money: 'more', team: 'more', settings: 'more', link: 'more',
  sale: 'pos', bills: 'pos', products: 'more', parties: 'more', stock: 'more',
};

const pageFromHash = () => location.hash.replace(/^#\/?/, '');

// Tells a waiter when the kitchen has finished something for one of their tables.
function WaiterAlerts() {
  const floor = useData('/pos/floor', 8000);
  const seen = useRef(null);
  useEffect(() => {
    if (!floor.data) return;
    const ready = floor.data.tables.filter((t) => t.bill?.ready > 0);
    if (seen.current) {
      for (const t of ready.filter((x) => !seen.current.has(x.id))) {
        chime();
        toast(`Food is ready for table ${t.name}`, { action: 'View', onAction: () => go(`sale?bill=${t.bill.id}`) });
      }
    }
    seen.current = new Set(ready.map((t) => t.id));
  }, [floor.data]);
  return null;
}

function Login({ onDone }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const config = useData('/config').data;
  const sending = useRef(false);

  async function submit(code) {
    if (sending.current) return;
    sending.current = true;
    try {
      await api('/login', { method: 'POST', body: { pin: code } });
      await onDone();
    } catch (e) {
      setError(e.message);
      setPin('');
    } finally {
      sending.current = false;
    }
  }

  const press = (digit) => {
    setError('');
    setPin((p) => (p.length < 6 ? p + digit : p));
  };
  useEffect(() => {
    if (pin.length === 6) submit(pin);
  }, [pin]);
  useEffect(() => {
    const key = (e) => {
      if (/^\d$/.test(e.key)) press(e.key);
      if (e.key === 'Backspace') setPin((p) => p.slice(0, -1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);

  return html`<main class="login">
    <img src="/icon.svg" alt="" width="72" height="72" />
    <h1>${config?.businessName || 'Kitchen'}</h1>
    <p class="muted">Enter your 6-digit PIN</p>
    <div class="dots" aria-label="${pin.length} of 6 digits entered">
      ${[0, 1, 2, 3, 4, 5].map((i) => html`<i class=${i < pin.length ? 'on' : ''}></i>`)}
    </div>
    <p class="error" role="alert">${error}</p>
    <div class="pad">
      ${['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(
        (d) => html`<button type="button" onClick=${() => press(d)}>${d}</button>`
      )}
      <span></span>
      <button type="button" onClick=${() => press('0')}>0</button>
      <button type="button" aria-label="Delete" onClick=${() => setPin((p) => p.slice(0, -1))}>⌫</button>
    </div>
    ${config?.demo &&
    html`<section class="demo-box">
      <p><b>Demo with sample data.</b> Nothing is saved after a restart. Tap to try:</p>
      <div class="row">
        ${config.demoPins.map((d) => html`<button type="button" class="btn" onClick=${() => submit(d.pin)}>${d.role}</button>`)}
      </div>
    </section>`}
  </main>`;
}

function Shell({ me, reloadMe }) {
  const role = me.user.role;
  const [page, setPage] = useState(pageFromHash());
  const [billId, setBillId] = useState(null);
  const allowed = ACCESS[role];
  const [wanted, query = ''] = page.split('?');
  const current = allowed.includes(wanted) ? wanted : NAV[role][0][0];
  // A nav button that is on screen lights up itself; otherwise its parent does.
  const lit = NAV[role].some(([key]) => key === current) ? current : PARENT[current];
  const Page = PAGES[current];

  useEffect(() => {
    const change = () => {
      setPage(pageFromHash());
      window.scrollTo(0, 0);
    };
    const bill = (e) => setBillId(e.detail);
    window.addEventListener('hashchange', change);
    window.addEventListener('open-bill', bill);
    return () => {
      window.removeEventListener('hashchange', change);
      window.removeEventListener('open-bill', bill);
    };
  }, []);

  // Online orders need attention whichever screen is open.
  const watch = useData(role === 'owner' || role === 'counter' ? '/home' : null, 15000);
  const waiting = watch.data?.open.pending || 0;
  const seen = useRef(null);
  useEffect(() => {
    if (!watch.data) return;
    if (seen.current !== null && waiting > seen.current) {
      chime();
      toast('New online order', { action: 'View', onAction: () => (location.hash = '#/orders') });
    }
    seen.current = waiting;
  }, [watch.data]);

  return html`<div class="shell">
    <header class="top">
      <b>${me.settings.businessName}</b>
      <span class="muted">${me.user.name}</span>
    </header>
    <nav aria-label="Main">
      ${NAV[role].map(([key, label]) => {
        const on = key === lit;
        return html`<a key=${key} href="#/${key}" class=${on ? 'on' : ''} aria-current=${on ? 'page' : undefined}>
          <${Icon} name=${key} />
          <span>${label}</span>
          ${key === 'orders' && waiting > 0 && html`<em>${waiting}</em>`}
        </a>`;
      })}
    </nav>
    <main class="page"><${Page} key=${page} me=${me} reloadMe=${reloadMe} params=${new URLSearchParams(query)} /></main>
    ${role === 'waiter' && html`<${WaiterAlerts} />`}
    ${billId && html`<${BillSheet} id=${billId} onClose=${() => setBillId(null)} />`}
  </div>`;
}

function App() {
  const [me, setMe] = useState(null); // null = checking, false = signed out
  const load = async () => {
    try {
      const data = await api('/me');
      setMe(data);
      document.title = data.settings.businessName;
    } catch (error) {
      if (error.status !== 401) toast(error.message, { kind: 'error' });
      setMe(false);
    }
  };
  useEffect(() => {
    load();
    const out = () => setMe(false);
    window.addEventListener('signed-out', out);
    return () => window.removeEventListener('signed-out', out);
  }, []);

  return html`
    ${me === null && html`<p class="loading">Loading…</p>`}
    ${me === false && html`<${Login} onDone=${load} />`}
    ${me && html`<${Shell} me=${me} reloadMe=${load} />`}
    <${Toasts} />
  `;
}

const root = document.getElementById('app');
root.textContent = '';
render(html`<${App} />`, root);
