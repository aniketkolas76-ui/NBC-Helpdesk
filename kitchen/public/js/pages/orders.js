// Order list, payments and the bill.
import {
  html, useState, useData, api, attempt, money, niceDay, clockTime, toast, whatsappLink,
  SOURCES, STATUS, PAY_NAMES, Button, Sheet, Chips, Badge, Empty, Loading,
} from '../ui.js';

export const openBill = (id) => window.dispatchEvent(new CustomEvent('open-bill', { detail: id }));

const setStatus = (order, status) =>
  api(`/orders/${order.id}/status`, { method: 'PATCH', body: { status, from: order.status } });
const setPayment = (id, payment) => api(`/orders/${id}/pay`, { method: 'PATCH', body: { payment } });

function OrderCard({ order, today, reload }) {
  const status = STATUS[order.status];
  const source = SOURCES[order.source];
  const [paying, setPaying] = useState(false);

  const move = async (to, message) => {
    await attempt(() => setStatus(order, to), message);
    await reload();
  };
  const cancel = async () => {
    const what = order.status === 'pending' ? 'Reject' : 'Cancel';
    const refund = ['cash', 'upi', 'card'].includes(order.payment)
      ? ` Remember to return ${money(order.total)} (${PAY_NAMES[order.payment]}).`
      : '';
    if (confirm(`${what} order #${order.number}?${refund}`)) await move('cancelled', `Order #${order.number} cancelled`);
  };
  const pay = async (method) => {
    await attempt(() => setPayment(order.id, method), `#${order.number} paid by ${PAY_NAMES[method]}`);
    setPaying(false);
    await reload();
  };
  const open = !['done', 'cancelled'].includes(order.status);

  return html`<article class="card order ${order.status}">
    <header>
      <b class="number">#${order.number}</b>
      <span>${source.icon} ${source.name}</span>
      <${Badge} tone=${status.tone}>${status.icon} ${status.name}<//>
      <time>${order.day !== today ? `${niceDay(order.day)}, ` : ''}${clockTime(order.createdAt)}</time>
    </header>
    <ul class="lines">
      ${order.lines.map((l) => html`<li><b>${l.qty}×</b> ${l.name}</li>`)}
    </ul>
    ${order.note && html`<p class="note">📝 ${order.note}</p>`}
    ${(order.customerName || order.customerPhone) &&
    html`<p class="muted">
      👤 ${order.customerName}
      ${order.customerPhone && html` · <a href="tel:+91${order.customerPhone}">${order.customerPhone}</a>`}
      ${order.customerAddress && html`<br />📍 ${order.customerAddress}`}
    </p>`}
    <p class="total">
      <b>${money(order.total)}</b>
      ${order.status !== 'cancelled' &&
      html`<${Badge} tone=${order.payment ? 'green' : 'amber'}>${order.payment ? `✓ ${PAY_NAMES[order.payment]}` : 'Not paid'}<//>`}
    </p>
    ${paying &&
    html`<div class="row pay-row">
      <span>Paid by</span>
      ${['cash', 'upi', 'card'].map((m) => html`<${Button} key=${m} onClick=${() => pay(m)}>${PAY_NAMES[m]}<//>`)}
    </div>`}
    <footer class="row">
      ${order.status === 'pending' &&
      html`<${Button} class="green grow" onClick=${() => move('new', `Order #${order.number} sent to kitchen`)}>✓ Accept<//>
        <${Button} class="danger" onClick=${cancel}>Reject<//>`}
      ${status.next && html`<${Button} class="primary grow" onClick=${() => move(status.next)}>${status.action}<//>`}
      ${order.status === 'done' && html`<${Button} onClick=${() => move('ready')}>↩ Not handed over<//>`}
      ${order.status !== 'cancelled' && !order.payment &&
      html`<${Button} onClick=${() => setPaying(!paying)}>💰 Take payment<//>`}
      <${Button} onClick=${() => openBill(order.id)}>🧾 Bill<//>
      ${open && order.status !== 'pending' && html`<${Button} class="quiet" onClick=${cancel}>Cancel<//>`}
    </footer>
  </article>`;
}

export function Orders() {
  const [view, setView] = useState('active');
  const { data, error, reload } = useData(view === 'active' ? '/orders' : '/orders?view=day', 5000);

  const orders = data?.orders || [];
  // Online orders waiting for an answer go first; finished but unpaid ones get their own list.
  const unpaid = view === 'active' ? orders.filter((o) => o.status === 'done') : [];
  const list =
    view === 'active'
      ? [...orders.filter((o) => o.status === 'pending'), ...orders.filter((o) => !['pending', 'done'].includes(o.status))]
      : orders;
  const card = (o) => html`<${OrderCard} key=${o.id} order=${o} today=${data.today} reload=${reload} />`;

  return html`
    <div class="title-row">
      <h1>Orders</h1>
      <a class="btn primary" href="#/new">＋ New order</a>
    </div>
    <${Chips}
      label="Which orders"
      value=${view}
      onChange=${setView}
      options=${[{ value: 'active', label: 'Active' }, { value: 'day', label: 'All today' }]}
    />
    ${!data && html`<${Loading} error=${error} retry=${reload} />`}
    ${data && !orders.length &&
    html`<${Empty} icon="🍽️" title=${view === 'active' ? 'No orders waiting' : 'No orders yet today'}>
      <p class="muted">New orders appear here.</p>
    <//>`}
    ${data && html`<div class="grid">${list.map(card)}</div>`}
    ${unpaid.length > 0 &&
    html`<h2>Finished but not paid</h2>
      <div class="grid">${unpaid.map(card)}</div>`}
  `;
}

function billText(bill) {
  const { order, business, upi } = bill;
  return [
    `*${business.name}*`,
    `${order.invoiceNo ? `Invoice ${order.invoiceNo} · ` : ''}Order #${order.number} · ${niceDay(order.day)}`,
    '',
    ...order.lines.map((l) => `${l.qty} × ${l.name} — ${money(l.qty * l.price)}`),
    '',
    order.tax ? `GST: ${money(order.tax)}` : null,
    `*Total: ${money(order.total)}*`,
    upi ? `Pay by UPI to ${upi.id}` : null,
    'Thank you! 🙏',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

export function BillSheet({ id, onClose }) {
  const { data, error, reload } = useData(`/orders/${id}/bill`);
  if (!data) return html`<${Sheet} title="Bill" onClose=${onClose}><${Loading} error=${error} retry=${reload} /><//>`;
  const { order, business, upi, sourceName } = data;
  const half = Math.floor(order.tax / 2);
  const pay = async (method) => {
    if (await attempt(() => setPayment(order.id, method), `Paid by ${PAY_NAMES[method]}`)) await reload();
  };
  const undo = async () => {
    if (await attempt(() => setPayment(order.id, null), 'Marked as not paid')) await reload();
  };

  return html`<${Sheet} title="Bill #${order.number}" onClose=${onClose}>
    <div class="receipt ${business.receiptWidth === 58 ? 'narrow' : ''}">
      <h3>${business.name}</h3>
      <p>${business.address}</p>
      ${business.phone && html`<p>Ph: ${business.phone}</p>`}
      ${business.gstin && html`<p>GSTIN: ${business.gstin}</p>`}
      ${business.fssai && html`<p>FSSAI: ${business.fssai}</p>`}
      <hr />
      ${order.invoiceNo && html`<p>${business.gstin ? 'Tax invoice' : 'Invoice'} ${order.invoiceNo}</p>`}
      <p>Order #${order.number} · ${sourceName}<br />${niceDay(order.day)}, ${clockTime(order.createdAt)}</p>
      ${order.customerName && html`<p>${order.customerName} ${order.customerPhone}</p>`}
      <hr />
      <table>
        <tbody>
          ${order.lines.map(
            (l) => html`<tr><td>${l.qty} × ${l.name}</td><td>${money(l.qty * l.price)}</td></tr>`
          )}
        </tbody>
        <tfoot>
          <tr><td>Subtotal</td><td>${money(order.subtotal)}</td></tr>
          ${order.tax > 0 &&
          html`<tr><td>${business.taxIncluded ? 'Incl. ' : ''}CGST ${business.taxRate / 2}%</td><td>${money(half)}</td></tr>
            <tr><td>${business.taxIncluded ? 'Incl. ' : ''}SGST ${business.taxRate / 2}%</td><td>${money(order.tax - half)}</td></tr>`}
          <tr class="grand"><td>Total</td><td>${money(order.total)}</td></tr>
        </tfoot>
      </table>
      ${upi &&
      html`<div class="upi">
        <img src=${upi.qr} alt="UPI QR code" width="160" height="160" />
        <p>Scan to pay ${money(order.total)}<br />${upi.id}</p>
      </div>`}
      <p>${order.payment ? `Paid: ${PAY_NAMES[order.payment]}` : ''}</p>
      <p>Thank you! 🙏</p>
    </div>
    <div class="row no-print">
      <${Button} class="primary grow" onClick=${() => window.print()}>🖨️ Print<//>
      <a class="btn green grow" target="_blank" rel="noopener" href=${whatsappLink(order.customerPhone, billText(data))}>💬 WhatsApp<//>
    </div>
    ${order.status !== 'cancelled' &&
    html`<div class="row no-print pay-row">
      ${order.payment
        ? order.payment !== 'app' && html`<${Button} class="quiet" onClick=${undo}>Undo payment<//>`
        : html`<span>Paid by</span>
            ${['cash', 'upi', 'card'].map((m) => html`<${Button} key=${m} onClick=${() => pay(m)}>${PAY_NAMES[m]}<//>`)}`}
    </div>`}
    ${!upi && !order.payment && html`<p class="muted no-print">Add your UPI ID in Settings to show a payment QR here.</p>`}
  <//>`;
}
