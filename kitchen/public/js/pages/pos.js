// The restaurant floor: tables at a glance, counter sales and the day's paid bills.
import {
  html, useState, useData, api, attempt, money, toast, niceDay, clockTime, go,
  Button, Sheet, Field, Empty, Loading, PAY_NAMES,
} from '../ui.js';
import { InvoiceSheet } from './sale.js';

const minutes = (since, now) => Math.max(0, Math.floor((new Date(now) - new Date(since)) / 60000));

function TableSheet({ table, onClose, reload }) {
  const [form, setForm] = useState({ name: table.name || '', area: table.area || '', seats: String(table.seats || 4) });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const save = async (active = true) => {
    const body = { ...form, seats: Number(form.seats || 4), active };
    const work = table.id
      ? () => api(`/tables/${table.id}`, { method: 'PUT', body })
      : () => api('/tables', { method: 'POST', body });
    if (await attempt(work, active ? 'Saved' : 'Table removed')) {
      await reload();
      onClose();
    }
  };
  return html`<${Sheet} title=${table.id ? `Table ${table.name}` : 'Add a table'} onClose=${onClose}>
    <${Field} label="Table name or number"><input value=${form.name} maxlength="20" onInput=${set('name')} placeholder="e.g. T1" /><//>
    <div class="two">
      <${Field} label="Area (optional)"><input value=${form.area} maxlength="30" onInput=${set('area')} placeholder="e.g. Terrace" /><//>
      <${Field} label="Seats"><input type="number" min="1" max="50" value=${form.seats} onInput=${set('seats')} /><//>
    </div>
    <div class="row">
      <${Button} class="primary grow" onClick=${() => save()}>Save<//>
      ${table.id && html`<${Button} class="danger" onClick=${() => confirm(`Remove table ${table.name}?`) && save(false)}>Remove<//>`}
    </div>
  <//>`;
}

export function Floor({ me }) {
  const manage = me.user.role !== 'waiter';
  const { data, error, reload } = useData('/pos/floor', 5000);
  const [editing, setEditing] = useState(false);
  const [table, setTable] = useState(null);
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;
  const areas = [...new Set(data.tables.map((t) => t.area))];

  const tile = (t) => {
    const bill = t.bill;
    const state = bill ? (bill.ready > 0 ? 'ready' : 'busy') : 'free';
    return html`<button
      type="button"
      key=${t.id}
      class="table ${state}"
      onClick=${() => (editing ? setTable(t) : go(bill ? `sale?bill=${bill.id}` : `sale?table=${t.id}`))}
    >
      <b>${t.name}</b>
      ${editing
        ? html`<span>Edit ›</span>`
        : bill
          ? html`<strong>${money(bill.total)}</strong>
              <span>${minutes(bill.since, data.now)} min${bill.guests ? ` · ${bill.guests} 👤` : ''}</span>
              <span>${bill.ready > 0 ? '🔔 Food ready' : bill.cooking > 0 ? '🔥 Cooking' : '🍽️ Served'}</span>`
          : html`<span>Free · ${t.seats} seats</span>`}
    </button>`;
  };

  return html`
    <div class="title-row">
      <h1>${manage ? 'Billing' : 'Tables'}</h1>
      ${manage && html`<a class="btn" href="#/bills">🧾 Paid bills</a>`}
    </div>
    <a class="btn primary huge" href="#/sale">＋ Counter sale / takeaway</a>
    ${data.counter.length > 0 &&
    html`<h2>Saved counter bills</h2>
      <div class="floor">
        ${data.counter.map(
          (b) => html`<button type="button" key=${b.id} class="table ${b.ready > 0 ? 'ready' : 'busy'}" onClick=${() => go(`sale?bill=${b.id}`)}>
            <b>#${b.number}</b>
            <strong>${money(b.total)}</strong>
            <span>${minutes(b.since, data.now)} min${b.customerName ? ` · ${b.customerName}` : ''}</span>
            <span>${b.ready > 0 ? '🔔 Food ready' : 'Not paid'}</span>
          </button>`
        )}
      </div>`}
    ${areas.map(
      (area) => html`<section key=${area}>
        <h2>${area || 'Tables'}</h2>
        <div class="floor">${data.tables.filter((t) => t.area === area).map(tile)}</div>
      </section>`
    )}
    ${!data.tables.length &&
    html`<${Empty} icon="🪑" title="No tables yet">
      <p class="muted">${manage ? 'Add your tables to take dine-in orders.' : 'Ask the cashier or owner to add the tables.'}</p>
    <//>`}
    ${manage &&
    html`<div class="row">
      ${(editing || !data.tables.length) && html`<${Button} class="primary" onClick=${() => setTable({})}>＋ Table<//>`}
      ${data.tables.length > 0 && html`<${Button} onClick=${() => setEditing(!editing)}>${editing ? 'Done editing' : '✏️ Edit tables'}<//>`}
    </div>`}
    ${table && html`<${TableSheet} table=${table} reload=${reload} onClose=${() => setTable(null)} />`}
  `;
}

export function Bills({ me }) {
  const [day, setDay] = useState('');
  const { data, error, reload } = useData(day ? `/bills?day=${day}` : '/bills', 15000);
  const [open, setOpen] = useState(null);
  const total = data?.bills.reduce((n, b) => n + b.total - b.refunded, 0) || 0;
  return html`
    <div class="title-row">
      <h1>Paid bills</h1>
      <a class="btn quiet" href="#/pos">‹ Billing</a>
    </div>
    ${data &&
    html`<${Field} label="Day">
      <input type="date" value=${data.day} max=${data.today} onChange=${(e) => setDay(e.target.value)} />
    <//>`}
    ${!data && html`<${Loading} error=${error} retry=${reload} />`}
    ${data && !data.bills.length && html`<${Empty} icon="🧾" title="No paid bills on ${niceDay(data.day)}" />`}
    ${data && data.bills.length > 0 &&
    html`<p class="muted">${data.bills.length} bill${data.bills.length > 1 ? 's' : ''} · ${money(total)}</p>
      <ul class="rows">
        ${data.bills.map(
          (b) => html`<li key=${b.id}>
            <button type="button" class="row-main" onClick=${() => setOpen(b.id)}>
              <span class="grow">
                <b>${b.tableName ? `Table ${b.tableName}` : 'Counter'}${b.customerName ? ` · ${b.customerName}` : ''}</b>
                <small>${b.invoiceNo} · ${clockTime(b.paidAt)} · ${(b.methods || '').split(' + ').map((m) => PAY_NAMES[m] || 'No charge').join(' + ')}</small>
                ${b.refunded > 0 && html`<small class="short">${money(b.refunded)} returned</small>`}
              </span>
              <b>${money(b.total)}</b>
              <i aria-hidden="true">›</i>
            </button>
          </li>`
        )}
      </ul>`}
    ${open && html`<${InvoiceSheet} id=${open} role=${me.user.role} onClose=${() => { setOpen(null); reload(); }} />`}
  `;
}
