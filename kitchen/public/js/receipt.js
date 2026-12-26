// The printed bill: table bills, counter sales and party orders share this layout.
import { html, money, amount, niceDay, clockTime, PAY_NAMES } from './ui.js';

const qtyText = (i) => (i.unit === 'kg' ? `${amount(i.qty)} kg` : amount(i.qty));

// bill: { business, title, number, when, about, items, subtotal, discount, roundOff, total, taxes, payments, refunds }
export function Receipt({ bill }) {
  const { business, items, taxes } = bill;
  const added = bill.total - bill.subtotal + bill.discount - bill.roundOff; // GST charged on top
  return html`<div class="receipt ${business.receiptWidth === 58 ? 'narrow' : ''}">
    <h3>${business.name}</h3>
    ${business.address && html`<p>${business.address}</p>`}
    ${business.phone && html`<p>Ph: ${business.phone}</p>`}
    ${business.gstin && html`<p>GSTIN: ${business.gstin}</p>`}
    ${business.fssai && html`<p>FSSAI: ${business.fssai}</p>`}
    <p><b>${bill.title}</b></p>
    <hr />
    ${bill.number && html`<p>No. ${bill.number}</p>`}
    <p>${bill.when}</p>
    ${bill.about && html`<p>${bill.about}</p>`}
    <hr />
    <table>
      <tbody>
        ${items.map(
          (i) => html`<tr>
            <td>${i.name}<small>${qtyText(i)} × ${money(i.price)}${i.hsn ? ` · HSN ${i.hsn}` : ''}</small></td>
            <td>${money(i.amount)}</td>
          </tr>`
        )}
      </tbody>
      <tfoot>
        <tr><td>Subtotal</td><td>${money(bill.subtotal)}</td></tr>
        ${bill.discount > 0 && html`<tr><td>Discount</td><td>−${money(bill.discount)}</td></tr>`}
        ${added > 0 && html`<tr><td>GST</td><td>${money(added)}</td></tr>`}
        ${bill.roundOff !== 0 && html`<tr><td>Round off</td><td>${money(bill.roundOff)}</td></tr>`}
        <tr class="grand"><td>Total</td><td>${money(bill.total)}</td></tr>
      </tfoot>
    </table>
    ${taxes.length > 0 &&
    html`<table class="gst">
      <thead><tr><th>GST</th><th>Taxable</th><th>CGST</th><th>SGST</th></tr></thead>
      <tbody>${taxes.map((t) => {
        const half = Math.floor(t.tax / 2);
        return html`<tr><td>${t.rate}%</td><td>${money(t.taxable)}</td><td>${money(half)}</td><td>${money(t.tax - half)}</td></tr>`;
      })}</tbody>
    </table>`}
    ${(bill.payments || []).map(
      (p) => html`<p>${p.amount < 0 ? 'Returned' : 'Paid'} ${money(Math.abs(p.amount))} · ${PAY_NAMES[p.method]}</p>`
    )}
    ${(bill.refunds || []).map((r) => html`<p>Credit note ${r.creditNo} · ${niceDay(r.day)}</p>`)}
    <p>Thank you! 🙏</p>
  </div>`;
}

// The same bill as a WhatsApp message.
export function receiptText(bill) {
  return [
    `*${bill.business.name}*`,
    `${bill.title}${bill.number ? ` ${bill.number}` : ''} · ${bill.when}`,
    '',
    ...bill.items.map((i) => `${qtyText(i)} × ${i.name} — ${money(i.amount)}`),
    '',
    bill.discount > 0 ? `Discount: −${money(bill.discount)}` : null,
    bill.taxes.length ? `GST: ${money(bill.taxes.reduce((n, t) => n + t.tax, 0))}` : null,
    `*Total: ${money(bill.total)}*`,
    bill.upiId ? `Pay by UPI to ${bill.upiId}` : null,
    'Thank you! 🙏',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

// Turns a restaurant bill from the server into what the receipt needs.
export const fromBill = (b) => ({
  business: b.business,
  title: b.status !== 'paid' ? 'Bill (not yet paid)' : b.business.gstin ? 'Tax invoice' : 'Bill',
  number: b.invoiceNo,
  when: `${niceDay(b.day)}, ${clockTime(b.paidAt || b.openedAt)}`,
  about: [b.tableName ? `Table ${b.tableName}` : 'Counter', b.customerName, b.customerPhone].filter(Boolean).join(' · '),
  items: b.items,
  subtotal: b.subtotal,
  discount: b.discount,
  roundOff: b.roundOff,
  total: b.payable ?? b.total,
  taxes: b.taxes,
  payments: b.payments,
  refunds: b.refunds,
  upiId: b.upi?.id,
});
