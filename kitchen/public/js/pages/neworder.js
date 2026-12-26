// Take an order: tap dishes, place. Details are optional.
import {
  html, useState, useEffect, useData, api, attempt, money, toast, SOURCES, Button, Sheet, Chips, Field, Diet, Loading,
} from '../ui.js';
import { openBill } from './orders.js';

const APP_SOURCES = ['swiggy', 'zomato'];

// Same sum as the server, so the screen shows what will be charged.
function preview(subtotal, source, settings) {
  const rate = settings.chargeTax[source] ? settings.taxRate : 0;
  if (!rate) return { tax: 0, total: subtotal };
  if (settings.taxIncluded) return { tax: subtotal - Math.round((subtotal * 100) / (100 + rate)), total: subtotal };
  const tax = Math.round((subtotal * rate) / 100);
  return { tax, total: subtotal + tax };
}

export function NewOrder({ me }) {
  const menu = useData('/menu', 20000);
  const [source, setSource] = useState('walkin');
  const [brand, setBrand] = useState(0);
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState({});
  const [details, setDetails] = useState(false);
  const [who, setWho] = useState({ phone: '', name: '', address: '', note: '' });
  const [payment, setPayment] = useState('');
  const [known, setKnown] = useState(null);

  const digits = who.phone.replace(/\D/g, '').slice(-10);
  useEffect(() => {
    setKnown(null);
    if (digits.length !== 10) return undefined;
    let current = true;
    api(`/customers/${digits}`)
      .then((c) => {
        if (!current || !c) return;
        setKnown(c);
        // Fill only what is still empty, so typing is never overwritten.
        setWho((w) => ({ ...w, name: w.name || c.name, address: w.address || c.address }));
      })
      .catch(() => {});
    return () => (current = false);
  }, [digits]);

  if (!menu.data) return html`<${Loading} error=${menu.error} retry=${menu.reload} />`;
  // Restaurant-only brands are not offered for delivery.
  const brands = menu.data.brands.filter((b) => b.inDelivery);
  const dishes = menu.data.dishes.filter((d) => brands.some((b) => b.id === d.brandId));
  const byId = new Map(dishes.map((d) => [d.id, d]));
  const lines = Object.entries(cart)
    .map(([id, qty]) => ({ dish: byId.get(Number(id)), qty }))
    .filter((l) => l.dish);
  const count = lines.reduce((n, l) => n + l.qty, 0);
  const subtotal = lines.reduce((n, l) => n + l.qty * l.dish.price, 0);
  const { tax, total } = preview(subtotal, source, me.settings);

  const change = (id, by) =>
    setCart((c) => {
      const qty = Math.min(99, (c[id] || 0) + by);
      const next = { ...c, [id]: qty };
      if (qty <= 0) delete next[id];
      return next;
    });

  const shown = dishes.filter(
    (d) => (!brand || d.brandId === brand) && d.name.toLowerCase().includes(search.trim().toLowerCase())
  );
  const categories = [...new Set(shown.map((d) => d.category))];

  const repeat = () => {
    const next = {};
    for (const l of known.lastOrder.lines) {
      if (byId.get(l.dishId)?.available) next[l.dishId] = l.qty;
    }
    setCart(next);
    if (Object.keys(next).length < known.lastOrder.lines.length) toast('Some dishes are no longer available');
  };

  const place = async () => {
    let order;
    const ok = await attempt(async () => {
      order = await api('/orders', {
        method: 'POST',
        body: {
          source,
          ...who,
          payment: APP_SOURCES.includes(source) ? null : payment || null,
          lines: lines.map((l) => ({ dishId: l.dish.id, qty: l.qty })),
        },
      });
    });
    if (!ok) return menu.reload();
    toast(`Order #${order.number} sent to kitchen`, { action: 'Bill', onAction: () => openBill(order.id) });
    location.hash = '#/orders';
  };

  const set = (key) => (e) => setWho({ ...who, [key]: e.target.value });

  return html`
    <div class="title-row">
      <h1>New order</h1>
      <a class="btn quiet" href="#/orders">Cancel</a>
    </div>
    <${Chips}
      label="Order from"
      value=${source}
      onChange=${setSource}
      options=${['walkin', 'phone', 'whatsapp', 'swiggy', 'zomato'].map((k) => ({
        value: k,
        label: `${SOURCES[k].icon} ${SOURCES[k].name}`,
      }))}
    />
    <input class="search" type="search" placeholder="🔍 Find a dish" aria-label="Find a dish" value=${search} onInput=${(e) => setSearch(e.target.value)} />
    ${brands.length > 1 &&
    html`<${Chips}
      label="Brand"
      value=${brand}
      onChange=${setBrand}
      options=${[{ value: 0, label: 'All' }, ...brands.map((b) => ({ value: b.id, label: `${b.emoji} ${b.name}` }))]}
    />`}
    ${!dishes.length && html`<p class="card">No dishes yet. The owner can add them under More → Menu.</p>`}
    ${categories.map(
      (category) => html`<section key=${category}>
        <h2>${category}</h2>
        <div class="dish-grid">
          ${shown
            .filter((d) => d.category === category)
            .map(
              (d) => html`<div class="dish-wrap" key=${d.id}>
                <button type="button" class="dish ${cart[d.id] ? 'picked' : ''}" disabled=${!d.available} onClick=${() => change(d.id, 1)}>
                  <span class="pic">${d.emoji}</span>
                  <span class="name"><${Diet} diet=${d.diet} /> ${d.name}</span>
                  <span class="price">${d.available ? money(d.price) : 'Sold out'}</span>
                </button>
                ${cart[d.id] > 0 &&
                html`<span class="count" aria-label="${cart[d.id]} added">${cart[d.id]}</span>
                  <button type="button" class="minus" aria-label="Remove one ${d.name}" onClick=${() => change(d.id, -1)}>−</button>`}
              </div>`
            )}
        </div>
      </section>`
    )}

    <div class="cart-bar">
      ${count
        ? html`<button type="button" class="summary" onClick=${() => setDetails(true)}>
              <b>${count} item${count > 1 ? 's' : ''} · ${money(total)}</b>
              <span>Add customer, note or payment ›</span>
            </button>
            <${Button} class="primary" onClick=${place}>Place order ✓<//>`
        : html`<p>Tap a dish to add it</p>`}
    </div>

    ${details &&
    html`<${Sheet} title="Order details" onClose=${() => setDetails(false)}>
      <ul class="cart-lines">
        ${lines.map(
          (l) => html`<li key=${l.dish.id}>
            <span>${l.dish.name}</span>
            <div class="stepper">
              <button type="button" aria-label="Less" onClick=${() => change(l.dish.id, -1)}>−</button>
              <b>${l.qty}</b>
              <button type="button" aria-label="More" onClick=${() => change(l.dish.id, 1)}>＋</button>
            </div>
            <b>${money(l.qty * l.dish.price)}</b>
          </li>`
        )}
      </ul>
      <${Field} label="Customer phone">
        <input type="tel" inputmode="numeric" maxlength="15" value=${who.phone} onInput=${set('phone')} placeholder="10-digit number" />
      <//>
      ${known &&
      html`<div class="card welcome">
        <span>👋 Returning customer · ${known.orders} past order${known.orders === 1 ? '' : 's'}</span>
        ${known.lastOrder &&
        html`<${Button} onClick=${repeat}>Repeat: ${known.lastOrder.lines.map((l) => `${l.qty}× ${l.name}`).join(', ')}<//>`}
      </div>`}
      <${Field} label="Name"><input value=${who.name} maxlength="60" onInput=${set('name')} /><//>
      <${Field} label="Delivery address"><textarea rows="2" maxlength="250" value=${who.address} onInput=${set('address')}></textarea><//>
      <${Field} label="Note for the kitchen"><input value=${who.note} maxlength="200" onInput=${set('note')} placeholder="e.g. less spicy" /><//>
      ${APP_SOURCES.includes(source)
        ? html`<p class="muted">Payment is collected by ${SOURCES[source].name}.</p>`
        : html`<p class="label">Payment</p>
            <${Chips}
              label="Payment"
              value=${payment}
              onChange=${setPayment}
              options=${[{ value: '', label: 'Pay later' }, { value: 'cash', label: '💵 Cash' }, { value: 'upi', label: '📱 UPI' }, { value: 'card', label: '💳 Card' }]}
            />`}
      <div class="sum">
        <span>Subtotal</span><span>${money(subtotal)}</span>
        ${tax > 0 && html`<span>GST${me.settings.taxIncluded ? ' (included)' : ''}</span><span>${money(tax)}</span>`}
        <b>Total</b><b>${money(total)}</b>
      </div>
      <${Button} class="primary huge" disabled=${!count} onClick=${place}>Place order ✓<//>
    <//>`}
  `;
}
