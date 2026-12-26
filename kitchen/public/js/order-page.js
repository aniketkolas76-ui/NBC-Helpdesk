// The customer's ordering page: pick dishes, send, then follow the order.
import {
  html, render, useState, useEffect, useData, api, attempt, money, toast, STATUS,
  Toasts, Button, Sheet, Chips, Field, Diet, Loading,
} from './ui.js';

const STORE = 'lastOrder';
const STEPS = [
  ['pending', 'Sent — waiting for the kitchen to accept'],
  ['new', 'Accepted'],
  ['cooking', 'Being cooked'],
  ['ready', 'Ready!'],
  ['done', 'Completed. Enjoy your meal'],
];

function Menu({ onPlaced }) {
  const { data, error, reload } = useData('/public/menu', 30000);
  const [brand, setBrand] = useState(0);
  const [cart, setCart] = useState({});
  const [checkout, setCheckout] = useState(false);
  const [who, setWho] = useState({ name: '', phone: '', address: '', note: '' });
  useEffect(() => {
    if (data) document.title = `Order from ${data.business.name}`;
  }, [data]);
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;

  const { business, brands, dishes, taxRate, taxIncluded } = data;
  const lines = dishes.filter((d) => cart[d.id] && d.available).map((d) => ({ dish: d, qty: cart[d.id] }));
  const count = lines.reduce((n, l) => n + l.qty, 0);
  const subtotal = lines.reduce((n, l) => n + l.qty * l.dish.price, 0);
  const tax = taxRate && !taxIncluded ? Math.round((subtotal * taxRate) / 100) : 0;
  const change = (id, by) => setCart((c) => ({ ...c, [id]: Math.max(0, Math.min(20, (c[id] || 0) + by)) }));
  const set = (key) => (e) => setWho({ ...who, [key]: e.target.value });
  const shown = dishes.filter((d) => !brand || d.brandId === brand);
  const categories = [...new Set(shown.map((d) => d.category))];

  const place = async () => {
    if (!who.name.trim()) return toast('Please enter your name', { kind: 'error' });
    if (who.phone.replace(/\D/g, '').length < 10) return toast('Please enter your 10-digit phone number', { kind: 'error' });
    const body = { ...who, lines: lines.map((l) => ({ dishId: l.dish.id, qty: l.qty })) };
    let placed;
    if (await attempt(async () => (placed = await api('/public/orders', { method: 'POST', body })))) onPlaced(placed.token);
    else await reload();
  };

  return html`<main class="page">
    <h1>${business.name}</h1>
    <p class="muted">${business.address}${business.fssai ? ` · FSSAI ${business.fssai}` : ''}</p>
    ${brands.length > 1 &&
    html`<${Chips} label="Brand" value=${brand} onChange=${setBrand}
      options=${[{ value: 0, label: 'All' }, ...brands.map((b) => ({ value: b.id, label: `${b.emoji} ${b.name}` }))]} />`}
    ${categories.map(
      (category) => html`<section key=${category}>
        <h2>${category}</h2>
        <ul class="rows">
          ${shown
            .filter((d) => d.category === category)
            .map(
              (d) => html`<li key=${d.id} class=${d.available ? '' : 'off'}>
                <span class="pic">${d.emoji}</span>
                <span class="grow pad-row"><b><${Diet} diet=${d.diet} /> ${d.name}</b><span>${money(d.price)}</span></span>
                ${!d.available
                  ? html`<span class="muted">Sold out</span>`
                  : cart[d.id]
                    ? html`<div class="stepper">
                        <button type="button" aria-label="Less ${d.name}" onClick=${() => change(d.id, -1)}>−</button>
                        <b>${cart[d.id]}</b>
                        <button type="button" aria-label="More ${d.name}" onClick=${() => change(d.id, 1)}>＋</button>
                      </div>`
                    : html`<${Button} class="primary" aria-label="Add ${d.name}" onClick=${() => change(d.id, 1)}>Add<//>`}
              </li>`
            )}
        </ul>
      </section>`
    )}
    ${count > 0 &&
    html`<div class="cart-bar">
      <${Button} class="primary huge" onClick=${() => setCheckout(true)}>
        View order · ${count} item${count > 1 ? 's' : ''} · ${money(subtotal + tax)}
      <//>
    </div>`}
    ${checkout &&
    html`<${Sheet} title="Your order" onClose=${() => setCheckout(false)}>
      <ul class="cart-lines">
        ${lines.map((l) => html`<li key=${l.dish.id}><span>${l.qty} × ${l.dish.name}</span><b>${money(l.qty * l.dish.price)}</b></li>`)}
      </ul>
      <div class="sum">
        ${tax > 0 && html`<span>GST</span><span>${money(tax)}</span>`}
        <b>Total</b><b>${money(subtotal + tax)}</b>
      </div>
      <${Field} label="Your name"><input value=${who.name} maxlength="60" autocomplete="name" onInput=${set('name')} /><//>
      <${Field} label="Phone number"><input type="tel" value=${who.phone} maxlength="15" autocomplete="tel" onInput=${set('phone')} /><//>
      <${Field} label="Delivery address" hint="Leave empty if you will pick it up.">
        <textarea rows="2" maxlength="250" autocomplete="street-address" value=${who.address} onInput=${set('address')}></textarea>
      <//>
      <${Field} label="Any requests?"><input value=${who.note} maxlength="200" onInput=${set('note')} /><//>
      <p class="muted">Your details are used only to prepare and deliver this order.</p>
      <${Button} class="primary huge" disabled=${!count} onClick=${place}>Send order ✓<//>
    <//>`}
  </main>`;
}

function Tracking({ token, onAgain }) {
  const { data, error, reload } = useData(`/public/orders/${encodeURIComponent(token)}`, 8000);
  useEffect(() => {
    if (error?.status === 404) onAgain();
  }, [error]);
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;
  const at = STEPS.findIndex(([key]) => key === data.status);

  return html`<main class="page center">
    <h1>Order #${data.number}</h1>
    ${data.status === 'cancelled'
      ? html`<p class="banner">${STATUS.cancelled.icon} This order was cancelled. Please call the kitchen.</p>`
      : html`<ol class="steps">
          ${STEPS.map(
            ([key, label], i) => html`<li key=${key} class=${i < at ? 'past' : i === at ? 'now' : ''} aria-current=${i === at ? 'step' : undefined}>
              ${i <= at ? '✅' : '⬜'} ${label}
            </li>`
          )}
        </ol>`}
    <section class="card">
      <ul class="cart-lines">
        ${data.lines.map((l) => html`<li key=${l.name}><span>${l.qty} × ${l.name}</span><b>${money(l.qty * l.price)}</b></li>`)}
      </ul>
      <div class="sum">
        ${data.tax > 0 && html`<span>GST</span><span>${money(data.tax)}</span>`}
        <b>Total</b><b>${money(data.total)}</b>
      </div>
    </section>
    ${data.paid && html`<p class="banner good">✅ Payment received</p>`}
    ${data.upi &&
    html`<section class="card">
      <h3>Pay by UPI (or pay cash)</h3>
      <a class="btn primary huge" href=${data.upi.link}>📱 Pay ${money(data.total)}</a>
      <img src=${data.upi.qr} alt="UPI QR code" width="180" height="180" />
      <p class="muted">${data.upi.id}</p>
    </section>`}
    ${data.businessPhone && html`<p><a class="btn" href="tel:${data.businessPhone}">📞 Call the kitchen</a></p>`}
    <${Button} onClick=${onAgain}>Order something else<//>
  </main>`;
}

function App() {
  const [token, setToken] = useState(localStorage.getItem(STORE));
  const placed = (value) => {
    localStorage.setItem(STORE, value);
    setToken(value);
    window.scrollTo(0, 0);
  };
  const again = () => {
    localStorage.removeItem(STORE);
    setToken(null);
  };
  return html`
    ${token ? html`<${Tracking} token=${token} onAgain=${again} />` : html`<${Menu} onPlaced=${placed} />`}
    <${Toasts} />
  `;
}

const root = document.getElementById('app');
root.textContent = '';
render(html`<${App} />`, root);
