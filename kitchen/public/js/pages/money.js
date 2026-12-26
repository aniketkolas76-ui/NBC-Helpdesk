// Reports, expenses and closing the day's cash.
import {
  html, useState, useData, api, attempt, money, amount, toPaise, niceDay, toast, addDays, todayIn,
  PAY_NAMES, Button, Chips, Field, Toggle, Empty, Loading,
} from '../ui.js';
const short = (day) => niceDay(day, { day: 'numeric', month: 'short' });

// One series, one colour. Long ranges are grouped into weeks so bars stay readable.
function SalesBars({ days }) {
  const [picked, setPicked] = useState(null);
  const [asTable, setAsTable] = useState(false);
  const weekly = days.length > 45;
  const points = [];
  for (let i = 0; i < days.length; i += weekly ? 7 : 1) {
    const group = days.slice(i, i + (weekly ? 7 : 1));
    points.push({
      day: group[0].day,
      name: weekly ? `Week of ${short(group[0].day)}` : niceDay(group[0].day),
      sales: group.reduce((n, d) => n + d.sales, 0),
      orders: group.reduce((n, d) => n + d.orders, 0),
    });
  }
  const best = points.reduce((a, b) => (b.sales > a.sales ? b : a), points[0]);
  const max = Math.max(best.sales, 1);
  const shown = points.find((p) => p.day === picked) || best;

  return html`<section class="card chart">
    <h3>Sales by ${weekly ? 'week' : 'day'}</h3>
    <p class="readout">
      <b>${money(shown.sales)}</b> · ${shown.name} · ${shown.orders} orders${!picked && best.sales > 0 ? ' (best)' : ''}
    </p>
    <div class="columns" onPointerLeave=${() => setPicked(null)}>
      ${points.map(
        (p) => html`<button
          type="button"
          key=${p.day}
          class=${p.day === shown.day ? 'on' : ''}
          aria-label="${p.name}: ${money(p.sales)}, ${p.orders} orders"
          onPointerEnter=${() => setPicked(p.day)}
          onFocus=${() => setPicked(p.day)}
          onClick=${() => setPicked(p.day)}
        ><i style=${{ height: `${(p.sales / max) * 100}%` }}></i></button>`
      )}
    </div>
    <div class="axis"><span>${short(points[0].day)}</span><span>${short(points[points.length - 1].day)}</span></div>
    <button type="button" class="link" onClick=${() => setAsTable(!asTable)}>${asTable ? 'Hide table' : 'Show as table'}</button>
    ${asTable &&
    html`<table class="plain">
      <thead><tr><th>${weekly ? 'Week' : 'Day'}</th><th>Orders</th><th>Sales</th></tr></thead>
      <tbody>${points.map((p) => html`<tr key=${p.day}><td>${p.name}</td><td>${p.orders}</td><td>${money(p.sales)}</td></tr>`)}</tbody>
    </table>`}
  </section>`;
}

function RankBars({ title, rows }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return html`<section class="card chart">
    <h3>${title}</h3>
    <ul class="hbars">
      ${rows.map(
        (r) => html`<li key=${r.label}>
          <span>${r.label}</span><b>${r.text}</b>
          <div class="track"><i style=${{ width: `${(r.value / max) * 100}%` }}></i></div>
          ${r.sub && html`<small>${r.sub}</small>`}
        </li>`
      )}
    </ul>
  </section>`;
}

// Where each ingredient went, whichever counter sold the food.
function Usage({ rows }) {
  const [all, setAll] = useState(false);
  if (!rows.length) return null;
  const list = all ? rows : rows.slice(0, 8);
  const cell = (n) => (Math.abs(n) > 0.0005 ? amount(n) : '–');
  return html`<section class="card">
    <h3>Where the stock went</h3>
    <p class="muted">One kitchen, one store room: every sale reduces the same stock.</p>
    <div class="scroll"><table class="plain">
      <thead><tr><th>Item</th><th>Delivery</th><th>Restaurant</th><th>Party</th><th>Wasted</th><th>Count change</th><th>In stock</th></tr></thead>
      <tbody>${list.map(
        (u) => html`<tr key=${u.id}>
          <td>${u.name} <small>${u.unit}</small></td>
          <td>${cell(u.delivery)}</td><td>${cell(u.restaurant)}</td><td>${cell(u.party)}</td><td>${cell(u.wasted)}</td>
          <td class=${u.counted < 0 ? 'short' : ''}>${cell(u.counted)}</td><td>${amount(u.stock)}</td>
        </tr>`
      )}</tbody>
    </table></div>
    ${rows.length > 8 && html`<button type="button" class="link" onClick=${() => setAll(!all)}>${all ? 'Show fewer' : `Show all ${rows.length} items`}</button>`}
  </section>`;
}

function Reports({ me }) {
  const today = todayIn(me.settings.timezone);
  const [preset, setPreset] = useState('7');
  const [custom, setCustom] = useState({ from: addDays(today, -13), to: today });
  const from = preset === 'custom' ? custom.from : addDays(today, -(Number(preset) - 1));
  const to = preset === 'custom' ? custom.to : today;
  const query = `from=${from}&to=${to}`;
  const { data, error, reload } = useData(from && to ? `/reports?${query}` : null);

  const picker = html`
    <${Chips} label="Period" value=${preset} onChange=${setPreset}
      options=${[{ value: '1', label: 'Today' }, { value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: 'custom', label: 'Pick dates' }]} />
    ${preset === 'custom' &&
    html`<div class="two">
      <${Field} label="From"><input type="date" value=${custom.from} max=${custom.to} onChange=${(e) => setCustom({ ...custom, from: e.target.value })} /><//>
      <${Field} label="To"><input type="date" value=${custom.to} max=${today} onChange=${(e) => setCustom({ ...custom, to: e.target.value })} /><//>
    </div>`}
  `;
  if (!data) return html`${picker}<${Loading} error=${error} retry=${reload} />`;

  const spend = [
    ['Delivery app commission', data.commission],
    ['Ingredients used', data.foodCost],
    ['Wasted food', data.waste],
    ['Other expenses', data.expenseTotal],
  ];

  return html`
    ${picker}
    <div class="stats">
      <div class="stat"><span>Sales (without GST)</span><b>${money(data.sales)}</b></div>
      <div class="stat"><span>Orders</span><b>${data.orders}</b></div>
      <div class="stat"><span>Average order</span><b>${money(data.orders ? Math.round(data.gross / data.orders / 100) * 100 : 0)}</b></div>
      <div class="stat ${data.profit >= 0 ? 'good' : 'poor'}"><span>Estimated profit</span><b>${money(data.profit)}</b></div>
    </div>

    <section class="card">
      <h3>Where the money goes</h3>
      <table class="plain money-table">
        <tbody>
          <tr><td>Sales (without GST)</td><td>${money(data.sales)}</td></tr>
          ${spend.map(([name, value]) => html`<tr key=${name}><td>− ${name}</td><td>${money(value)}</td></tr>`)}
          ${data.expenses.map((e) => html`<tr class="sub" key=${e.category}><td>${e.category}</td><td>${money(e.amount)}</td></tr>`)}
          <tr class="grand"><td>Estimated profit</td><td>${money(data.profit)}</td></tr>
        </tbody>
      </table>
      <p class="muted">GST collected: ${money(data.tax)} (not counted as income). Stock bought: ${money(data.stockBought)} (counted as a cost when it is used).</p>
      ${(data.discounts > 0 || data.refunds.count > 0) &&
      html`<p class="muted">Already taken off sales: discounts ${money(data.discounts)}, returns ${money(data.refunds.amount)} (${data.refunds.count}).</p>`}
      ${data.packagedSales > 0 && html`<p class="muted">Of the sales, shop products brought in ${money(data.packagedSales)}.</p>`}
      ${data.dishesWithoutRecipe > 0 &&
      html`<p class="banner">⚠ ${data.dishesWithoutRecipe} dish(es) sold have no recipe or cost, so profit looks higher than it is.</p>`}
    </section>

    ${data.byDay.length > 1 && html`<${SalesBars} key=${query} days=${data.byDay} />`}
    ${data.bySource.length > 0 &&
    html`<${RankBars} title="Where orders come from" rows=${data.bySource.map((s) => ({
      label: s.name,
      value: s.sales,
      text: money(s.sales),
      sub: `${s.orders} orders${s.commission ? ` · you keep ${money(s.sales - s.commission)} after commission` : ''}`,
    }))} />`}
    ${data.topDishes.length > 0 &&
    html`<${RankBars} title="Best sellers" rows=${data.topDishes.map((d) => ({
      label: d.name,
      value: d.qty,
      text: `${d.qty} sold`,
      sub: money(d.sales),
    }))} />`}
    <${Usage} rows=${data.usage} />
    ${data.collected.length > 0 &&
    html`<section class="card">
      <h3>Money received</h3>
      <table class="plain">
        <tbody>${data.collected.map((c) => html`<tr key=${c.method}><td>${PAY_NAMES[c.method]}</td><td>${money(c.amount)}</td></tr>`)}</tbody>
      </table>
    </section>`}
    ${data.gstRates.length > 0 &&
    html`<section class="card">
      <h3>GST by rate</h3>
      <table class="plain">
        <thead><tr><th>Rate</th><th>Taxable</th><th>CGST</th><th>SGST</th></tr></thead>
        <tbody>${data.gstRates.map(
          (g) => html`<tr key=${g.rate}><td>${g.rate}%</td><td>${money(g.taxable)}</td><td>${money(Math.floor(g.tax / 2))}</td><td>${money(g.tax - Math.floor(g.tax / 2))}</td></tr>`
        )}</tbody>
      </table>
      <p class="muted">Before returns. Credit notes are listed in the invoice download.</p>
    </section>`}
    ${data.removed.length > 0 &&
    html`<section class="card">
      <h3>Items taken off bills</h3>
      <ul class="list">${data.removed.map(
        (r, i) => html`<li key=${i}>
          <span>${amount(r.qty)} × ${r.name}${r.cooked ? ' (already cooked)' : ''}</span><b>${money(r.amount)}</b>
          <small>${short(r.day)} · ${r.by}${r.reason ? ` · ${r.reason}` : ''}</small>
        </li>`
      )}</ul>
    </section>`}
    ${data.dayCloses.length > 0 &&
    html`<section class="card">
      <h3>Cash counts</h3>
      <table class="plain">
        <thead><tr><th>Day</th><th>Should be</th><th>Counted</th><th>Difference</th></tr></thead>
        <tbody>${data.dayCloses.map(
          (c) => html`<tr key=${c.day}><td>${short(c.day)}</td><td>${money(c.expected)}</td><td>${money(c.counted)}</td><td>${money(c.counted - c.expected)}</td></tr>`
        )}</tbody>
      </table>
    </section>`}
    <div class="row">
      <a class="btn" href="/api/export/invoices.csv?${query}" download>⬇ GST invoices (Excel/CSV)</a>
      <a class="btn" href="/api/export/orders.csv?${query}" download>⬇ Orders (Excel/CSV)</a>
      <a class="btn" href="/api/export/expenses.csv?${query}" download>⬇ Expenses (Excel/CSV)</a>
    </div>
  `;
}

function Expenses({ me }) {
  const owner = me.user.role === 'owner';
  const today = todayIn(me.settings.timezone);
  const { data, error, reload } = useData(owner ? `/expenses?from=${addDays(today, -29)}&to=${today}` : '/expenses');
  const [category, setCategory] = useState('Gas');
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const [fromCash, setFromCash] = useState(true);
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;

  const add = async () => {
    if (!(Number(value) > 0)) return toast('Enter the amount', { kind: 'error' });
    const body = { category, amount: toPaise(value), note, fromCash };
    if (await attempt(() => api('/expenses', { method: 'POST', body }), 'Expense saved')) {
      setValue('');
      setNote('');
      await reload();
    }
  };
  const remove = async (e) => {
    if (!confirm(`Delete ${e.category} ${money(e.amount)}?`)) return;
    await attempt(() => api(`/expenses/${e.id}`, { method: 'DELETE' }), 'Deleted');
    await reload();
  };

  return html`
    <section class="card">
      <h3>Add an expense</h3>
      <${Chips} label="Category" value=${category} onChange=${setCategory} options=${data.categories.map((c) => ({ value: c, label: c }))} />
      <${Field} label="Amount (₹)"><input type="number" min="0" step="any" inputmode="decimal" value=${value} onInput=${(e) => setValue(e.target.value)} /><//>
      <${Field} label="Note (optional)"><input value=${note} maxlength="120" onInput=${(e) => setNote(e.target.value)} /><//>
      <${Toggle} on=${fromCash} onChange=${setFromCash} label="Paid from the cash drawer" />
      <${Button} class="primary huge" onClick=${add}>Save expense<//>
      <p class="muted">Ingredient purchases go under Stock → Purchase, so they are not counted twice.</p>
    </section>
    <h2>${owner ? 'Last 30 days' : 'Today'}</h2>
    ${!data.expenses.length && html`<p class="muted">No expenses yet.</p>`}
    <ul class="rows">
      ${data.expenses.map(
        (e) => html`<li key=${e.id}>
          <span class="grow pad-row"><b>${e.category}</b><small>${short(e.day)}${e.fromCash ? ' · cash' : ''}${e.note ? ` · ${e.note}` : ''}</small></span>
          <b>${money(e.amount)}</b>
          ${owner && html`<button type="button" class="icon-btn" aria-label="Delete expense" onClick=${() => remove(e)}>✕</button>`}
        </li>`
      )}
    </ul>
  `;
}

function CloseDay({ me }) {
  const { data, error, reload } = useData('/dayclose');
  const [opening, setOpening] = useState('');
  const [counted, setCounted] = useState('');
  const [note, setNote] = useState('');
  const [redo, setRedo] = useState(false);
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;

  const { closed } = data;
  const verdict = (diff) =>
    diff === 0 ? '✅ Matches exactly' : diff > 0 ? `⚠ ${money(diff)} extra in the drawer` : `⚠ ${money(-diff)} short`;

  if (closed && !redo) {
    return html`<section class="card">
      <h3>${niceDay(data.day)} is closed</h3>
      <p class="big-number">${verdict(closed.counted - closed.expected)}</p>
      <div class="sum">
        <span>Opening cash</span><span>${money(closed.opening)}</span>
        <span>+ Cash sales</span><span>${money(closed.cashSales)}</span>
        <span>− Cash paid out</span><span>${money(closed.cashOut)}</span>
        <b>Should be</b><b>${money(closed.expected)}</b>
        <b>Counted</b><b>${money(closed.counted)}</b>
      </div>
      <p class="muted">Closed by ${closed.closedBy}${closed.note ? ` · ${closed.note}` : ''}</p>
      ${me.user.role === 'owner' && html`<${Button} onClick=${() => setRedo(true)}>Redo the count<//>`}
    </section>`;
  }

  const expected = toPaise(opening) + data.cashSales - data.cashOut;
  const save = async () => {
    if (opening === '' || counted === '') return toast('Enter both cash amounts', { kind: 'error' });
    const body = { opening: toPaise(opening), counted: toPaise(counted), note };
    if (await attempt(() => api('/dayclose', { method: 'POST', body }), 'Day closed')) {
      setRedo(false);
      await reload();
    }
  };

  return html`<section class="card">
    <h3>Close ${niceDay(data.day)}</h3>
    <${Field} label="Cash in the drawer at the start (₹)"><input type="number" min="0" step="any" inputmode="decimal" value=${opening} onInput=${(e) => setOpening(e.target.value)} /><//>
    <div class="sum">
      <span>+ Cash sales today</span><span>${money(data.cashSales)}</span>
      ${(data.cashFrom.restaurant !== 0 || data.cashFrom.party !== 0) &&
      html`<small>Kitchen ${money(data.cashFrom.kitchen)} · Restaurant ${money(data.cashFrom.restaurant)} · Parties ${money(data.cashFrom.party)}</small><small></small>`}
      <span>− Cash paid out today</span><span>${money(data.cashOut)}</span>
      <b>Should be in drawer</b><b>${money(expected)}</b>
    </div>
    <${Field} label="Cash you count now (₹)"><input type="number" min="0" step="any" inputmode="decimal" value=${counted} onInput=${(e) => setCounted(e.target.value)} /><//>
    ${counted !== '' && opening !== '' && html`<p class="big-number ${toPaise(counted) < expected ? 'short' : ''}">${verdict(toPaise(counted) - expected)}</p>`}
    <${Field} label="Note (optional)"><input value=${note} maxlength="200" onInput=${(e) => setNote(e.target.value)} /><//>
    <${Button} class="primary huge" onClick=${save}>Close the day<//>
  </section>`;
}

export function Money({ me }) {
  const owner = me.user.role === 'owner';
  const [tab, setTab] = useState(owner ? 'reports' : 'close');
  const tabs = [
    owner && { value: 'reports', label: '📊 Reports' },
    { value: 'expenses', label: '🧾 Expenses' },
    { value: 'close', label: '🔒 Close day' },
  ].filter(Boolean);
  const View = { reports: Reports, expenses: Expenses, close: CloseDay }[tab] || Empty;
  return html`
    <h1>Money</h1>
    <${Chips} label="Section" value=${tab} onChange=${setTab} options=${tabs} />
    <${View} me=${me} />
  `;
}
