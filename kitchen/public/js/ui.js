// Shared building blocks. Preact escapes all text, so names and notes are safe to show.
import { h, render } from '/vendor/preact.js';
import { useState, useEffect, useRef, useMemo, useCallback } from '/vendor/hooks.js';
import htm from '/vendor/htm.js';

export const html = htm.bind(h);
export { render, useState, useEffect, useRef, useMemo, useCallback };

export const SOURCES = {
  walkin: { name: 'Walk-in', icon: '🚶' },
  phone: { name: 'Phone', icon: '📞' },
  whatsapp: { name: 'WhatsApp', icon: '💬' },
  swiggy: { name: 'Swiggy', icon: '🛵' },
  zomato: { name: 'Zomato', icon: '🛵' },
  online: { name: 'Online', icon: '🌐' },
  dinein: { name: 'Dine-in', icon: '🍽️' },
  takeaway: { name: 'Takeaway', icon: '🥡' },
  party: { name: 'Party order', icon: '🎉' },
};
// Where a kitchen's own orders come from (the ones with their own commission settings).
export const DIRECT_SOURCES = ['walkin', 'phone', 'whatsapp', 'swiggy', 'zomato', 'online'];
export const PAY_NAMES = { cash: 'Cash', upi: 'UPI', card: 'Card', app: 'Paid in app' };

export const STATUS = {
  pending: { name: 'Waiting to accept', icon: '✋', tone: 'amber' },
  new: { name: 'New', icon: '🆕', tone: 'blue', next: 'cooking', action: 'Start cooking' },
  cooking: { name: 'Cooking', icon: '🔥', tone: 'amber', next: 'ready', action: 'Mark ready' },
  ready: { name: 'Ready', icon: '✅', tone: 'green', next: 'done', action: 'Handed over' },
  done: { name: 'Done', icon: '🏁', tone: 'grey' },
  cancelled: { name: 'Cancelled', icon: '✖', tone: 'red' },
};

export async function api(path, { method = 'GET', body } = {}) {
  const sending = method !== 'GET';
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: sending ? { 'content-type': 'application/json' } : {},
      body: sending ? JSON.stringify(body || {}) : undefined,
    });
  } catch {
    throw new Error('No connection. Check the internet and try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    if (res.status === 401 && path !== '/login') window.dispatchEvent(new Event('signed-out'));
    const error = new Error(data?.error || 'Something went wrong');
    error.status = res.status;
    throw error;
  }
  return data;
}

export function money(paise = 0) {
  const value = Math.abs(paise) / 100;
  const text = value.toLocaleString('en-IN', {
    minimumFractionDigits: paise % 100 ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return `${paise < 0 ? '−' : ''}₹${text}`;
}

export const toPaise = (text) => Math.round(Number(text || 0) * 100);
export const amount = (n) => Number(n).toLocaleString('en-IN', { maximumFractionDigits: 3 });

export function niceDay(day, options = { weekday: 'short', day: 'numeric', month: 'short' }) {
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-IN', options);
}

export const todayIn = (timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
export const addDays = (day, n) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
// Which screen, from the part after #/ — and what comes after the ? in it.
export const go = (to) => (location.hash = `#/${to}`);

export const clockTime = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });

// Loads an API path, optionally refreshing every few seconds.
export function useData(path, every) {
  const [state, setState] = useState({ data: null, error: null, path: null });
  const latest = useRef(0);
  const busy = useRef(false);
  const load = useCallback(async () => {
    if (!path) return;
    const mine = ++latest.current;
    busy.current = true;
    try {
      const data = await api(path);
      if (mine === latest.current) setState({ data, error: null, path });
    } catch (error) {
      if (mine === latest.current) setState((s) => ({ ...s, error, path }));
    } finally {
      busy.current = false;
    }
  }, [path]);
  useEffect(() => {
    load();
    if (!every) return undefined;
    const timer = setInterval(() => busy.current || load(), every);
    return () => clearInterval(timer);
  }, [load, every]);
  const current = state.path === path;
  return { data: current ? state.data : null, error: current ? state.error : null, reload: load };
}

// ---- messages ----
export function toast(message, options = {}) {
  window.dispatchEvent(new CustomEvent('toast', { detail: { message, ...options } }));
}

export function Toasts() {
  const [list, setList] = useState([]);
  useEffect(() => {
    let id = 0;
    const add = (event) => {
      const item = { id: ++id, ...event.detail };
      setList((l) => [...l.slice(-1), item]);
      setTimeout(() => setList((l) => l.filter((t) => t.id !== item.id)), item.action ? 6000 : 3500);
    };
    window.addEventListener('toast', add);
    return () => window.removeEventListener('toast', add);
  }, []);
  return html`<div class="toasts" role="status" aria-live="polite">
    ${list.map(
      (t) => html`<div class="toast ${t.kind || ''}" key=${t.id}>
        <span>${t.message}</span>
        ${t.action &&
        html`<button
          onClick=${() => {
            setList((l) => l.filter((x) => x.id !== t.id));
            t.onAction();
          }}
        >${t.action}</button>`}
      </div>`
    )}
  </div>`;
}

// Runs a change, showing any problem as a message. Returns true when it worked.
export async function attempt(work, success) {
  try {
    await work();
    if (success) toast(success);
    return true;
  } catch (error) {
    toast(error.message, { kind: 'error' });
    return false;
  }
}

// A button that ignores double taps while its action is running.
export function Button({ onClick, class: cls = '', disabled, children, type = 'button', ...rest }) {
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  useEffect(() => () => (alive.current = false), []);
  const click = async (event) => {
    if (!onClick || busy) return;
    setBusy(true);
    try {
      await onClick(event);
    } finally {
      if (alive.current) setBusy(false);
    }
  };
  return html`<button type=${type} class="btn ${cls}" disabled=${disabled || busy} onClick=${click} ...${rest}>
    ${children}
  </button>`;
}

export function Sheet({ title, onClose, children }) {
  const box = useRef(null);
  useEffect(() => {
    const before = document.activeElement;
    box.current.focus();
    const key = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('keydown', key);
      before?.focus?.();
    };
  }, []);
  return html`<div class="backdrop" onClick=${(e) => e.target === e.currentTarget && onClose()}>
    <div class="sheet" role="dialog" aria-modal="true" aria-label=${title} tabindex="-1" ref=${box}>
      <header>
        <h2>${title}</h2>
        <button type="button" class="icon-btn" aria-label="Close" onClick=${onClose}>✕</button>
      </header>
      <div class="sheet-body">${children}</div>
    </div>
  </div>`;
}

export const Field = ({ label, hint, children }) => html`<label class="field">
  <span>${label}</span>
  ${children}
  ${hint && html`<small>${hint}</small>`}
</label>`;

export const Chips = ({ options, value, onChange, label }) => html`<div class="chips" role="group" aria-label=${label}>
  ${options.map(
    (o) => html`<button
      type="button"
      key=${o.value}
      class="chip ${o.value === value ? 'on' : ''}"
      aria-pressed=${o.value === value}
      onClick=${() => onChange(o.value)}
    >${o.label}</button>`
  )}
</div>`;

export const Toggle = ({ on, onChange, label }) => html`<button
  type="button"
  role="switch"
  aria-checked=${on}
  class="toggle ${on ? 'on' : ''}"
  onClick=${(e) => {
    e.stopPropagation();
    onChange(!on);
  }}
>
  <i></i><span>${label}</span>
</button>`;

export const Badge = ({ tone = 'grey', children }) => html`<span class="badge ${tone}">${children}</span>`;

export const Empty = ({ icon, title, children }) => html`<div class="empty">
  <div class="big">${icon}</div>
  <h3>${title}</h3>
  ${children}
</div>`;

export const Loading = ({ error, retry }) =>
  error
    ? html`<${Empty} icon="📡" title=${error.message}><button class="btn" onClick=${retry}>Try again</button><//>`
    : html`<p class="loading">Loading…</p>`;

export const Diet = ({ diet }) => {
  const name = { veg: 'Veg', nonveg: 'Non-veg', egg: 'Egg' }[diet];
  return html`<span class="diet ${diet}" title=${name} aria-label=${name} role="img"></span>`;
};

const ICONS = {
  home: 'M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z',
  orders: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  kitchen: 'M12 3c1 4 6 5 6 11a6 6 0 0 1-12 0c0-3 2-4 2-6 2 1 3 2 3 4 2-2 2-5 1-9z',
  stock: 'M3 7.5 12 3l9 4.5v9L12 21l-9-4.5zM3 7.5l9 4.5 9-4.5M12 12v9',
  menu: 'M4 6h16M4 12h16M4 18h10',
  more: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  pos: 'M5 3h14v18H5zM8 7h8M8 11h2M14 11h2M8 15h2M14 15h2',
  parties: 'M4 21h16M5 21v-8h14v8M5 16h14M12 13V8M12 8c-2 0-2-3 0-5 2 2 2 5 0 5z',
};

export const Icon = ({ name }) => html`<svg viewBox="0 0 24 24" aria-hidden="true"><path d=${ICONS[name]} /></svg>`;

// ---- sound ----
let audio;
const unlock = () => {
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return;
  audio ||= new Ctx();
  if (audio.state === 'suspended') audio.resume();
};
// Browsers only allow sound after a tap, so unlock on the first one.
window.addEventListener('pointerdown', unlock);
window.addEventListener('keydown', unlock);

export const soundOn = () => localStorage.getItem('sound') !== 'off';
export const setSound = (on) => localStorage.setItem('sound', on ? 'on' : 'off');

export function chime() {
  if (!soundOn() || audio?.state !== 'running') return;
  [880, 1175].forEach((frequency, i) => {
    const start = audio.currentTime + i * 0.18;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = frequency;
    gain.gain.setValueAtTime(0.25, start);
    gain.gain.exponentialRampToValueAtTime(0.001, start + 0.35);
    osc.connect(gain).connect(audio.destination);
    osc.start(start);
    osc.stop(start + 0.36);
  });
}

export const whatsappLink = (phone, text) =>
  `https://wa.me/${phone ? `91${phone}` : ''}?text=${encodeURIComponent(text)}`;
