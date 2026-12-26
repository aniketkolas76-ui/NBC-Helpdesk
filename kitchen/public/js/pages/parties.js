// Party and bulk orders: quote, advance, shopping list, kitchen, balance.
import {
  html, useState, useEffect, useData, api, attempt, money, amount, toPaise, toast, niceDay, go, addDays, todayIn, whatsappLink,
  PAY_NAMES, STATUS, Button, Sheet, Chips, Field, Badge, Empty, Loading,
} from '../ui.js';
import { Receipt, receiptText } from '../receipt.js';

function stage(p) {
  if (p.status === 'cancelled') return ['red', 'Cancelled'];
  if (p.kitchen === 'done') return ['grey', 'Served'];
  if (p.kitchen) return ['amber', `Kitchen: ${STATUS[p.kitchen].name}`];
  if (p.status === 'confirmed') return ['green', 'Confirmed'];
  return ['blue', 'Quote'];
}
const longDay = (day) => niceDay(day, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const METHODS = [{ value: 'cash', label: '💵 Cash' }, { value: 'upi', label: '📱 UPI' }, { value: 'card', label: '💳 Card' }];

function List() {
  const [view, setView] = useState('upcoming');
  const { data, error, reload } = useData(view === 'past' ? '/parties?view=past' : '/parties', 20000);
  return html`
    <div class="title-row">
      <h1>Party orders</h1>
      <a class="btn primary" href="#/parties?new=1">＋ New booking</a>
    </div>
    <${Chips} label="Which bookings" value=${view} onChange=${setView}
      options=${[{ value: 'upcoming', label: 'Upcoming' }, { value: 'past', label: 'Past' }]} />
    ${!data && html`<${Loading} error=${error} retry=${reload} />`}
    ${data && !data.parties.length &&
    html`<${Empty} icon="🎉" title=${view === 'past' ? 'Nothing here yet' : 'No bookings coming up'}>
      <p class="muted">Make a quote for birthdays, office lunches and functions.</p>
    <//>`}
    <ul class="rows">
      ${data?.parties.map((p) => {
        const [tone, label] = stage(p);
        return html`<li key=${p.id}>
          <button type="button" class="row-main" onClick=${() => go(`parties?id=${p.id}`)}>
            <span class="grow">
              <b>${p.name}${p.guests ? ` · ${p.guests} guests` : ''}</b>
              <small>${p.eventDate === data.today ? 'Today' : longDay(p.eventDate)}${p.time ? ` · ${p.time}` : ''}</small>
              <span><${Badge} tone=${tone}>${label}<//></span>
            </span>
            <span class="right"><b>${money(p.total)}</b>
              ${p.status !== 'cancelled' && html`<small class=${p.paid < p.total ? 'short' : ''}>${p.paid >= p.total ? 'Paid' : `${money(p.total - p.paid)} due`}</small>`}
            </span>
          </button>
        </li>`;
      })}
    </ul>
  `;
}

function Form({ me, party }) {
  const menu = useData('/menu');
  const today = todayIn(me.settings.timezone);
  const [form, setForm] = useState({
    eventDate: party?.eventDate || addDays(today, 7),
    time: party?.time || '',
    name: party?.name || '',
    phone: party?.phone || '',
    guests: party?.guests ? String(party.guests) : '',
    address: party?.address || '',
    note: party?.note || '',
    discount: party?.discount ? String(party.discount / 100) : '',
  });
  const [lines, setLines] = useState(() =>
    party ? party.lines.map((l) => ({ dishId: l.dishId, qty: String(l.qty), price: String(l.price / 100) })) : [{ dishId: '', qty: '', price: '' }]
  );
  if (!menu.data) return html`<${Loading} error=${menu.error} retry=${menu.reload} />`;
  const { dishes } = menu.data;
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const setLine = (i, patch) => setLines(lines.map((l, n) => (n === i ? { ...l, ...patch } : l)));

  const subtotal = lines.reduce((n, l) => n + Math.round(toPaise(l.price) * Number(l.qty || 0)), 0);
  const afterDiscount = Math.max(0, subtotal - toPaise(form.discount));
  const rate = me.settings.chargeTax.party ? me.settings.taxRate : 0;
  const tax = rate && !me.settings.taxIncluded ? Math.round((afterDiscount * rate) / 100) : 0;
  const total = Math.round((afterDiscount + tax) / 100) * 100;

  const save = async () => {
    const filled = lines.filter((l) => l.dishId || l.qty);
    if (!form.name.trim()) return toast('Enter the customer name', { kind: 'error' });
    if (!filled.length || filled.some((l) => !l.dishId || !(Number(l.qty) > 0))) {
      return toast('Choose a dish and the number of plates on every line', { kind: 'error' });
    }
    const body = {
      ...form,
      guests: Number(form.guests || 0),
      discount: toPaise(form.discount),
      lines: filled.map((l) => ({ dishId: Number(l.dishId), qty: Number(l.qty), price: toPaise(l.price) })),
    };
    let id = party?.id;
    const ok = await attempt(async () => {
      if (party) await api(`/parties/${party.id}`, { method: 'PUT', body });
      else id = (await api('/parties', { method: 'POST', body })).id;
    }, 'Saved');
    if (ok) go(`parties?id=${id}`);
  };

  return html`
    <div class="title-row">
      <h1>${party ? 'Edit booking' : 'New booking'}</h1>
      <a class="btn quiet" href="#/parties${party ? `?id=${party.id}` : ''}">Cancel</a>
    </div>
    <section class="card">
      <div class="two">
        <${Field} label="Date"><input type="date" value=${form.eventDate} min=${today} onChange=${set('eventDate')} /><//>
        <${Field} label="Time needed"><input type="time" value=${form.time} onInput=${set('time')} /><//>
      </div>
      <div class="two">
        <${Field} label="Customer name"><input value=${form.name} maxlength="60" onInput=${set('name')} /><//>
        <${Field} label="Phone"><input type="tel" inputmode="numeric" value=${form.phone} onInput=${set('phone')} /><//>
      </div>
      <div class="two">
        <${Field} label="Guests"><input type="number" min="0" inputmode="numeric" value=${form.guests} onInput=${set('guests')} /><//>
        <${Field} label="Address or venue"><input value=${form.address} maxlength="250" onInput=${set('address')} /><//>
      </div>
      <${Field} label="Notes"><input value=${form.note} maxlength="300" onInput=${set('note')} placeholder="e.g. medium spicy, pack separately" /><//>
    </section>
    <section class="card">
      <h3>Food</h3>
      ${lines.map(
        (line, i) => html`<div class="party-row" key=${i}>
          <select aria-label="Dish" value=${line.dishId} onChange=${(e) => {
            const dish = dishes.find((d) => d.id === Number(e.target.value));
            setLine(i, { dishId: e.target.value, price: dish ? String(dish.price / 100) : '' });
          }}>
            <option value="">Choose a dish…</option>
            ${dishes.map((d) => html`<option value=${d.id}>${d.name}</option>`)}
          </select>
          <label>Plates<input type="number" min="1" inputmode="numeric" value=${line.qty} onInput=${(e) => setLine(i, { qty: e.target.value })} /></label>
          <label>₹ each<input type="number" min="0" step="any" inputmode="decimal" value=${line.price} onInput=${(e) => setLine(i, { price: e.target.value })} /></label>
          <button type="button" class="icon-btn" aria-label="Remove line" onClick=${() => setLines(lines.filter((_, n) => n !== i))}>✕</button>
        </div>`
      )}
      <${Button} onClick=${() => setLines([...lines, { dishId: '', qty: '', price: '' }])}>＋ Dish<//>
      <${Field} label="Discount (₹)"><input type="number" min="0" step="any" inputmode="decimal" value=${form.discount} onInput=${set('discount')} /><//>
      <div class="sum">
        <span>Food</span><span>${money(subtotal)}</span>
        ${tax > 0 && html`<span>GST</span><span>${money(tax)}</span>`}
        <b>Quote total</b><b>${money(total)}</b>
      </div>
    </section>
    <${Button} class="primary huge" onClick=${save}>Save booking<//>
  `;
}

function MoneySheet({ party, kind, onClose, reload }) {
  const refund = kind === 'cancel';
  const [value, setValue] = useState(String((refund ? party.paid : party.paid ? party.due : 0) / 100 || ''));
  const [method, setMethod] = useState('upi');
  const save = async () => {
    const body = refund ? { refund: toPaise(value), method } : { amount: toPaise(value), method };
    if (!refund && !(body.amount > 0)) return toast('Enter the amount', { kind: 'error' });
    const path = `/parties/${party.id}/${refund ? 'cancel' : 'payments'}`;
    if (await attempt(() => api(path, { method: 'POST', body }), refund ? 'Booking cancelled' : 'Payment saved')) {
      await reload();
      onClose();
    }
  };
  return html`<${Sheet} title=${refund ? 'Cancel booking' : 'Receive money'} onClose=${onClose}>
    ${refund
      ? html`<p>${party.paid ? `${money(party.paid)} has been received.` : 'Nothing has been received.'}${party.cooked ? ' The cooked food will be counted as waste.' : ''}</p>`
      : html`<p>Balance due: <b>${money(party.due)}</b></p>`}
    ${(!refund || party.paid > 0) &&
    html`<${Field} label=${refund ? 'Amount you are returning (₹)' : 'Amount received (₹)'}>
        <input type="number" min="0" step="any" inputmode="decimal" value=${value} onInput=${(e) => setValue(e.target.value)} />
      <//>
      <${Chips} label="How" value=${method} onChange=${setMethod} options=${METHODS} />
      ${!refund && method === 'upi' && party.upi && html`<div class="upi center"><img src=${party.upi.qr} alt="UPI QR code for the balance" width="170" height="170" />
        <p class="muted">This code asks for the full balance, ${money(party.due)}.</p></div>`}`}
    <${Button} class="${refund ? 'danger' : 'green'} huge" onClick=${save}>${refund ? 'Cancel the booking' : 'Save payment ✓'}<//>
  <//>`;
}

const quoteOf = (p) => ({
  business: p.business,
  title: p.invoiceNo ? (p.business.gstin ? 'Tax invoice' : 'Bill') : 'Party quote',
  number: p.invoiceNo,
  when: `For ${longDay(p.eventDate)}${p.time ? `, ${p.time}` : ''}`,
  about: [p.name, p.phone, p.guests ? `${p.guests} guests` : ''].filter(Boolean).join(' · '),
  items: p.lines.map((l) => ({ ...l, unit: 'pcs', hsn: '', amount: l.price * l.qty })),
  subtotal: p.subtotal,
  discount: p.discount,
  roundOff: p.roundOff,
  total: p.total,
  taxes: p.taxes,
  payments: p.payments,
  upiId: p.upi?.id,
});

function Detail({ id }) {
  const { data: p, error, reload } = useData(`/parties/${id}`, 15000);
  const [sheet, setSheet] = useState(null);
  if (!p) return html`<${Loading} error=${error} retry=${reload} />`;
  const [tone, label] = stage(p);
  const cancelled = p.status === 'cancelled';
  const short = p.ingredients.filter((i) => i.short > 0);
  const buy = [
    `Shopping for ${p.name}'s order on ${longDay(p.eventDate)}:`,
    ...short.map((i) => `• ${i.name} — ${amount(i.short)} ${i.unit}`),
  ].join('\n');
  const act = async (path, message) => {
    await attempt(() => api(`/parties/${id}/${path}`, { method: 'POST' }), message);
    await reload();
  };
  const quote = quoteOf(p);

  return html`
    <div class="title-row">
      <h1>${p.name}</h1>
      <a class="btn quiet" href="#/parties">‹ All bookings</a>
    </div>
    <p><${Badge} tone=${tone}>${label}<//> <b>${longDay(p.eventDate)}${p.time ? ` · ${p.time}` : ''}</b>${p.guests ? ` · ${p.guests} guests` : ''}</p>
    <p class="muted">
      ${p.phone && html`<a href="tel:+91${p.phone}">${p.phone}</a>`}${p.address && ` · 📍 ${p.address}`}
    </p>
    ${p.note && html`<p class="note">📝 ${p.note}</p>`}
    <div class="stats">
      <div class="stat"><span>Total</span><b>${money(p.total)}</b></div>
      <div class="stat good"><span>Received</span><b>${money(p.paid)}</b></div>
      <div class="stat ${p.due > 0 ? 'poor' : 'good'}"><span>Balance</span><b>${money(p.due)}</b></div>
    </div>

    ${!cancelled &&
    html`<div class="row">
      ${p.due > 0 && html`<${Button} class="green grow" onClick=${() => setSheet('pay')}>💰 ${p.paid ? 'Take balance' : 'Take advance'}<//>`}
      ${p.status === 'quote' && html`<${Button} onClick=${() => act('confirm', 'Booking confirmed')}>✓ Confirm without advance<//>`}
      ${p.status === 'confirmed' && !p.kitchen && html`<${Button} class="primary grow" onClick=${() => confirm('Send this order to the kitchen now?') && act('kitchen', 'Sent to kitchen')}>👨‍🍳 Send to kitchen<//>`}
    </div>`}

    <section class="card">
      <h3>Food</h3>
      <ul class="cart-lines">
        ${p.lines.map((l) => html`<li key=${l.dishId}><span>${l.qty} × ${l.name}<small>${money(l.price)} each</small></span><b>${money(l.price * l.qty)}</b></li>`)}
      </ul>
    </section>

    ${!cancelled && !p.cooked &&
    html`<section class="card">
      <h3>Ingredients needed</h3>
      ${p.noRecipe.length > 0 && html`<p class="banner">No recipe for ${p.noRecipe.join(', ')}, so they are not counted here.</p>`}
      ${p.ingredients.length > 0 &&
      html`<div class="scroll"><table class="plain">
        <thead><tr><th>Ingredient</th><th>Needed</th><th>In stock</th><th>Buy</th></tr></thead>
        <tbody>${p.ingredients.map(
          (i) => html`<tr key=${i.itemId}>
            <td>${i.name}${i.otherParties > 0 ? html`<small> · other bookings need ${amount(i.otherParties)}</small>` : ''}</td>
            <td>${amount(i.need)} ${i.unit}</td>
            <td>${amount(i.stock)}</td>
            <td class=${i.short > 0 ? 'short' : ''}>${i.short > 0 ? html`<b>${amount(i.short)}</b>` : '✓'}</td>
          </tr>`
        )}</tbody>
      </table></div>`}
      ${short.length
        ? html`<a class="btn green" target="_blank" rel="noopener" href=${whatsappLink('', buy)}>💬 Send shopping list</a>`
        : p.ingredients.length > 0 && html`<p class="banner good">✅ Everything needed is in stock.</p>`}
    </section>`}

    <div class="row">
      <${Button} class="grow" onClick=${() => setSheet('quote')}>🧾 ${p.invoiceNo ? 'Invoice' : 'Quote'}<//>
      ${!cancelled && !p.kitchen && html`<a class="btn" href="#/parties?edit=${p.id}">✏️ Edit</a>`}
      ${!cancelled && p.kitchen !== 'done' && html`<${Button} class="quiet" onClick=${() => setSheet('cancel')}>Cancel booking<//>`}
    </div>
    ${p.payments.length > 0 &&
    html`<p class="muted">${p.payments.map((x) => `${x.amount < 0 ? 'Returned' : 'Received'} ${money(Math.abs(x.amount))} by ${PAY_NAMES[x.method]} on ${niceDay(x.day)}`).join(' · ')}</p>`}

    ${(sheet === 'pay' || sheet === 'cancel') && html`<${MoneySheet} party=${p} kind=${sheet} reload=${reload} onClose=${() => setSheet(null)} />`}
    ${sheet === 'quote' &&
    html`<${Sheet} title=${p.invoiceNo ? 'Invoice' : 'Quote'} onClose=${() => setSheet(null)}>
      <${Receipt} bill=${quote} />
      <div class="row no-print">
        <${Button} class="primary grow" onClick=${() => window.print()}>🖨️ Print<//>
        <a class="btn green grow" target="_blank" rel="noopener" href=${whatsappLink(p.phone, receiptText(quote))}>💬 WhatsApp</a>
      </div>
    <//>`}
  `;
}

function Edit({ me, id }) {
  const { data, error, reload } = useData(`/parties/${id}`);
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;
  return html`<${Form} me=${me} party=${data} />`;
}

export function Parties({ me, params }) {
  if (params.get('new')) return html`<${Form} me=${me} />`;
  if (params.get('edit')) return html`<${Edit} me=${me} id=${Number(params.get('edit'))} />`;
  if (params.get('id')) return html`<${Detail} id=${Number(params.get('id'))} />`;
  return html`<${List} />`;
}
