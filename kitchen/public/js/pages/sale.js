// The till: pick food and shop goods, send a round to the kitchen, take payment.
import {
  html, useState, useEffect, useRef, useData, api, attempt, money, amount, toPaise, toast, go, whatsappLink,
  PAY_NAMES, Button, Sheet, Chips, Field, Toggle, Badge, Diet, Loading,
} from '../ui.js';
import { Receipt, receiptText, fromBill } from '../receipt.js';
import { Scanner, canScan, useKeyboardScanner } from '../scan.js';

const TICKET = { new: ['blue', '🆕 With kitchen'], cooking: ['amber', '🔥 Cooking'], ready: ['green', '🔔 Ready'], done: ['grey', '✓ Served'] };
const shown = (line) => (line.unit === 'kg' ? `${amount(line.qty)} kg` : `${amount(line.qty)}×`);

// The bill as it stands, asking the server again when the discount changes. The last
// answer stays on screen meanwhile (`fresh` is false), so nothing flickers.
function useBill(id, query) {
  const [state, setState] = useState({ data: null, error: null, query: null });
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (!id) return undefined;
    let current = true;
    api(`/bills/${id}${query}`)
      .then((data) => current && setState({ data, error: null, query }))
      .catch((error) => current && setState((s) => ({ ...s, error })));
    return () => (current = false);
  }, [id, query, turn]);
  return { data: state.data, error: state.error, fresh: state.query === query, reload: () => setTurn((n) => n + 1) };
}

function PaySheet({ id, onClose, onPaid }) {
  const [percent, setPercent] = useState('');
  const [other, setOther] = useState(null); // { type, text } when typing a discount
  const discountType = other ? other.type : 'percent';
  const discountValue = other ? (other.type === 'amount' ? toPaise(other.text) : Number(other.text || 0)) : Number(percent || 0);
  const query = `?discountType=${discountType}&discountValue=${discountValue || 0}`;
  const { data: bill, error, fresh, reload } = useBill(id, query);
  const [method, setMethod] = useState('cash');
  const [given, setGiven] = useState('');
  const [cashPart, setCashPart] = useState('');
  const [rest, setRest] = useState('upi');
  const [who, setWho] = useState(null);
  const upiPart = method === 'split' && rest === 'upi' && bill && toPaise(cashPart) > 0 ? bill.payable - toPaise(cashPart) : 0;
  const partCode = useData(upiPart > 0 ? `/bills/${id}${query}&upiAmount=${upiPart}` : null);

  if (!bill) return html`<${Sheet} title="Payment" onClose=${onClose}><${Loading} error=${error} retry=${reload} /><//>`;
  const total = bill.payable;
  const customer = who || { name: bill.customerName, phone: bill.customerPhone };
  const change = toPaise(given) - total;
  const added = total - bill.subtotal + bill.discount - bill.roundOff;

  const payments = () => {
    if (total === 0) return [];
    if (method !== 'split') return [{ method, amount: total }];
    const cash = toPaise(cashPart);
    if (!(cash > 0 && cash < total)) return null;
    return [{ method: 'cash', amount: cash }, { method: rest, amount: total - cash }];
  };
  const pay = async () => {
    const list = payments();
    if (!list) return toast('Enter the cash part, less than the total', { kind: 'error' });
    let result;
    const ok = await attempt(async () => {
      result = await api(`/bills/${id}/settle`, {
        method: 'POST',
        body: {
          discountType: bill.discountType,
          discountValue: bill.discountValue,
          payments: list,
          expectedTotal: total,
          customerName: customer.name,
          customerPhone: customer.phone,
        },
      });
    });
    if (ok) onPaid(result);
    else reload();
  };
  const notes = [...new Set([total, Math.ceil(total / 10000) * 10000, 50000, 200000])].filter((v) => v >= total).slice(0, 4);

  return html`<${Sheet} title="Take payment · ${bill.tableName ? `Table ${bill.tableName}` : 'Counter'}" onClose=${onClose}>
    <p class="label">Discount</p>
    <${Chips}
      label="Discount"
      value=${other ? 'other' : percent}
      onChange=${(v) => {
        if (v === 'other') return setOther({ type: 'amount', text: '' });
        setOther(null);
        setPercent(v);
      }}
      options=${[{ value: '', label: 'None' }, { value: '5', label: '5%' }, { value: '10', label: '10%' }, { value: 'other', label: 'Other' }]}
    />
    ${other &&
    html`<div class="two">
      <${Field} label=${other.type === 'amount' ? 'Discount (₹)' : 'Discount (%)'}>
        <input type="number" min="0" step="any" inputmode="decimal" value=${other.text} onInput=${(e) => setOther({ ...other, text: e.target.value })} />
      <//>
      <${Chips} label="Discount kind" value=${other.type} onChange=${(type) => setOther({ type, text: '' })}
        options=${[{ value: 'amount', label: '₹' }, { value: 'percent', label: '%' }]} />
    </div>`}
    <div class="sum">
      <span>Subtotal</span><span>${money(bill.subtotal)}</span>
      ${bill.discount > 0 && html`<span>Discount</span><span>−${money(bill.discount)}</span>`}
      ${added > 0 && html`<span>GST</span><span>${money(added)}</span>`}
      ${bill.roundOff !== 0 && html`<span>Round off</span><span>${money(bill.roundOff)}</span>`}
      <b class="due">To pay</b><b class="due">${money(total)}</b>
    </div>

    <p class="label">How are they paying?</p>
    <${Chips}
      label="Payment"
      value=${method}
      onChange=${setMethod}
      options=${[{ value: 'cash', label: '💵 Cash' }, { value: 'upi', label: '📱 UPI' }, { value: 'card', label: '💳 Card' }, { value: 'split', label: '➗ Split' }]}
    />
    ${method === 'cash' &&
    html`<${Field} label="Cash received (₹)"><input type="number" min="0" step="any" inputmode="decimal" value=${given} onInput=${(e) => setGiven(e.target.value)} /><//>
      <div class="chips">${notes.map((v) => html`<button type="button" class="chip" key=${v} onClick=${() => setGiven(String(v / 100))}>${money(v)}</button>`)}</div>
      ${given !== '' && html`<p class="big-number ${change < 0 ? 'short' : ''}">${change < 0 ? `${money(-change)} still to come` : `Give back ${money(change)}`}</p>`}`}
    ${method === 'split' &&
    html`<${Field} label="Cash part (₹)"><input type="number" min="0" step="any" inputmode="decimal" value=${cashPart} onInput=${(e) => setCashPart(e.target.value)} /><//>
      <p class="label">The rest, ${money(Math.max(0, total - toPaise(cashPart)))}, by</p>
      <${Chips} label="Rest by" value=${rest} onChange=${setRest} options=${[{ value: 'upi', label: '📱 UPI' }, { value: 'card', label: '💳 Card' }]} />`}
    ${method === 'upi' &&
    bill.upi &&
    html`<div class="upi center"><img src=${bill.upi.qr} alt="UPI QR code" width="190" height="190" />
      <p class="muted">Scan to pay ${money(total)}. Check your UPI app, then confirm.</p></div>`}
    ${upiPart > 0 &&
    partCode.data?.upi &&
    html`<div class="upi center"><img src=${partCode.data.upi.qr} alt="UPI QR code for the rest" width="190" height="190" />
      <p class="muted">Scan to pay the remaining ${money(upiPart)}. Take the cash too, then confirm.</p></div>`}

    <div class="two">
      <${Field} label="Customer phone (optional)"><input type="tel" inputmode="numeric" value=${customer.phone} onInput=${(e) => setWho({ ...customer, phone: e.target.value })} /><//>
      <${Field} label="Name (optional)"><input value=${customer.name} maxlength="60" onInput=${(e) => setWho({ ...customer, name: e.target.value })} /><//>
    </div>
    <${Button} class="green huge" disabled=${!fresh || (method === 'cash' && given !== '' && change < 0)} onClick=${pay}>Confirm payment ${money(total)} ✓<//>
  <//>`;
}

function ReturnSheet({ bill, onClose, onDone }) {
  const [qty, setQty] = useState({});
  const [restock, setRestock] = useState(true);
  const [method, setMethod] = useState(bill.payments.find((p) => p.amount > 0)?.method || 'cash');
  const [reason, setReason] = useState('');
  const open = bill.lines.filter((l) => l.qty - l.returned > 0.0005);
  const picked = open.filter((l) => qty[l.id] > 0);
  const value = picked.reduce((n, l) => n + Math.round((l.total * qty[l.id]) / l.qty), 0);

  const save = async () => {
    if (!picked.length) return toast('Choose what is being returned', { kind: 'error' });
    let result;
    const body = { method, reason, lines: picked.map((l) => ({ lineId: l.id, qty: qty[l.id], restock: restock && l.kind === 'packaged' })) };
    if (await attempt(async () => (result = await api(`/bills/${bill.id}/refund`, { method: 'POST', body })))) {
      toast(`Give back ${money(result.amount)} · ${result.creditNo}`);
      onDone();
    }
  };

  return html`<${Sheet} title="Return and refund" onClose=${onClose}>
    ${!open.length && html`<p class="muted">Everything on this bill has been returned.</p>`}
    <ul class="cart-lines">
      ${open.map((l) => {
        const left = Math.round((l.qty - l.returned) * 1000) / 1000;
        const step = l.unit === 'kg' ? left : 1;
        const now = qty[l.id] || 0;
        return html`<li key=${l.id}>
          <span>${l.name}<small>${amount(left)}${l.unit === 'kg' ? ' kg' : ''} can come back</small></span>
          <div class="stepper">
            <button type="button" aria-label="Fewer ${l.name}" onClick=${() => setQty({ ...qty, [l.id]: Math.max(0, now - step) })}>−</button>
            <b>${amount(now)}</b>
            <button type="button" aria-label="Return ${l.name}" onClick=${() => setQty({ ...qty, [l.id]: Math.min(left, now + step) })}>＋</button>
          </div>
        </li>`;
      })}
    </ul>
    ${picked.some((l) => l.kind === 'packaged') &&
    html`<${Toggle} on=${restock} onChange=${setRestock} label="Unopened: put back on the shelf" />`}
    <p class="label">Money back by</p>
    <${Chips} label="Refund by" value=${method} onChange=${setMethod}
      options=${[{ value: 'cash', label: '💵 Cash' }, { value: 'upi', label: '📱 UPI' }, { value: 'card', label: '💳 Card' }]} />
    <${Field} label="Reason (optional)"><input value=${reason} maxlength="120" onInput=${(e) => setReason(e.target.value)} /><//>
    <${Button} class="primary huge" disabled=${!picked.length} onClick=${save}>Refund${value ? ` about ${money(Math.round(value / 100) * 100)}` : ''}<//>
  <//>`;
}

export function InvoiceSheet({ id, role, onClose, fresh }) {
  const { data, error, reload } = useData(`/bills/${id}`);
  const [returning, setReturning] = useState(false);
  if (!data) return html`<${Sheet} title="Bill" onClose=${onClose}><${Loading} error=${error} retry=${reload} /><//>`;
  if (returning) {
    return html`<${ReturnSheet} bill=${data} onClose=${() => setReturning(false)} onDone=${() => { setReturning(false); reload(); }} />`;
  }
  const bill = fromBill(data);
  return html`<${Sheet} title=${data.status === 'paid' ? (fresh ? 'Paid ✓' : `Bill ${data.invoiceNo}`) : 'Bill'} onClose=${onClose}>
    <${Receipt} bill=${bill} />
    ${data.upi &&
    html`<div class="upi center no-print"><img src=${data.upi.qr} alt="UPI QR code" width="170" height="170" />
      <p class="muted">Scan to pay ${money(data.payable)}</p></div>`}
    <div class="row no-print">
      <${Button} class="primary grow" onClick=${() => window.print()}>🖨️ Print<//>
      <a class="btn green grow" target="_blank" rel="noopener" href=${whatsappLink(data.customerPhone, receiptText(bill))}>💬 WhatsApp<//>
    </div>
    <div class="row no-print pay-row">
      ${role !== 'waiter' && data.status === 'paid' && html`<${Button} class="quiet" onClick=${() => setReturning(true)}>↩ Return items<//>`}
      <${Button} class="grow" onClick=${onClose}>${fresh ? 'Done ✓' : 'Close'}<//>
    </div>
  <//>`;
}

function WeightSheet({ item, onAdd, onClose }) {
  const [kg, setKg] = useState('');
  const add = (value) => {
    if (!(value > 0)) return toast('Enter the weight', { kind: 'error' });
    onAdd(Math.round(value * 1000) / 1000);
  };
  return html`<${Sheet} title="${item.name} · ${money(item.price)} per kg" onClose=${onClose}>
    <div class="chips">
      ${[0.1, 0.25, 0.5, 1].map((v) => html`<button type="button" class="chip" key=${v} onClick=${() => add(v)}>${v < 1 ? `${v * 1000} g` : '1 kg'} · ${money(Math.round(item.price * v))}</button>`)}
    </div>
    <${Field} label="Or type the weight in grams">
      <input type="number" min="1" inputmode="numeric" value=${kg} onInput=${(e) => setKg(e.target.value)} />
    <//>
    <${Button} class="primary huge" onClick=${() => add(Number(kg) / 1000)}>Add${kg ? ` · ${money(Math.round((item.price * kg) / 1000))}` : ''}<//>
  <//>`;
}

export function Sale({ me, params }) {
  const role = me.user.role;
  const takesMoney = role !== 'waiter';
  const tableId = Number(params.get('table')) || null;
  const billId = Number(params.get('bill')) || null;
  const catalog = useData('/pos/catalog', 30000);
  const floor = useData('/pos/floor', 10000);
  const bill = useData(billId ? `/bills/${billId}` : null, 5000);
  const [cart, setCart] = useState({});
  const [note, setNote] = useState('');
  const [guests, setGuests] = useState('');
  const [category, setCategory] = useState('');
  const [search, setSearch] = useState('');
  const [weighing, setWeighing] = useState(null);
  const [scanning, setScanning] = useState(false);
  const [paying, setPaying] = useState(params.get('pay') === '1');
  const [invoice, setInvoice] = useState(null);
  const [panel, setPanel] = useState(false);
  const searchBox = useRef(null);

  const items = catalog.data?.items || [];

  const add = (item, qty = 1) => {
    if (!item.available) return toast(`${item.name} is sold out`, { kind: 'error' });
    setCart((c) => ({ ...c, [item.id]: Math.round(((c[item.id] || 0) + qty) * 1000) / 1000 }));
  };
  const change = (id, by) =>
    setCart((c) => {
      const next = { ...c, [id]: Math.round(((c[id] || 0) + by) * 1000) / 1000 };
      if (next[id] <= 0) delete next[id];
      return next;
    });
  const choose = (item) => (item.unit === 'kg' ? setWeighing(item) : add(item));
  const scanned = (code) => {
    setScanning(false);
    const item = items.find((i) => i.barcode && i.barcode === code.trim());
    if (!item) return toast(`No product with barcode ${code}`, { kind: 'error' });
    choose(item);
    setSearch('');
  };
  useKeyboardScanner(scanned);

  // Someone else may have opened this table while we were on the floor.
  const table = floor.data?.tables.find((t) => t.id === tableId);
  useEffect(() => {
    if (!billId && table?.bill) go(`sale?bill=${table.bill.id}`);
  }, [table?.bill?.id]);

  if (!catalog.data) return html`<${Loading} error=${catalog.error} retry=${catalog.reload} />`;
  if (billId && !bill.data) return html`<${Loading} error=${bill.error} retry=${bill.reload} />`;

  const current = bill.data;
  const open = !current || current.status === 'open';
  const dineIn = current ? Boolean(current.tableId) : Boolean(tableId);
  const name = current?.tableName || table?.name;
  const title = dineIn ? `Table ${name || ''}` : 'Counter sale';

  const byId = new Map(items.map((i) => [i.id, i]));
  const lines = Object.entries(cart)
    .map(([id, qty]) => ({ item: byId.get(Number(id)), qty }))
    .filter((l) => l.item);
  const added = lines.reduce((n, l) => n + Math.round(l.item.price * l.qty), 0);
  const addedCount = lines.reduce((n, l) => n + (l.item.unit === 'kg' ? 1 : l.qty), 0);
  const hasFood = lines.some((l) => l.item.kind === 'food');

  const categories = [...new Set(items.filter((i) => i.kind === 'food').map((i) => i.category))];
  const needle = search.trim().toLowerCase();
  const visible = items.filter((i) => {
    if (needle) return i.name.toLowerCase().includes(needle) || i.barcode === search.trim();
    if (category === 'shop') return i.kind === 'packaged';
    return !category || i.category === category && i.kind === 'food';
  });
  const groups = [...new Set(visible.map((i) => (i.kind === 'packaged' ? 'Shop' : i.category)))];

  const enter = (event) => {
    event.preventDefault();
    const text = search.trim();
    if (!text) return;
    const exact = items.find((i) => i.barcode && i.barcode === text);
    if (exact || visible.length === 1) {
      choose(exact || visible[0]);
      setSearch('');
    } else if (/^\d{4,}$/.test(text)) toast(`No product with barcode ${text}`, { kind: 'error' });
  };

  const send = async (pay) => {
    let result;
    const body = {
      billId,
      tableId: billId ? null : tableId,
      guests: Number(guests) || 0,
      note,
      lines: lines.map((l) => ({ dishId: l.item.id, qty: l.qty })),
    };
    if (!(await attempt(async () => (result = await api('/pos/rounds', { method: 'POST', body }))))) return;
    if (hasFood) toast(dineIn ? `Sent to kitchen for table ${name}` : 'Sent to kitchen');
    else toast('Added to the bill');
    setCart({});
    setNote('');
    setPanel(false);
    if (result.billId !== billId) {
      if (!pay && !dineIn) return go('pos');
      return go(`sale?bill=${result.billId}${pay ? '&pay=1' : ''}`);
    }
    await bill.reload();
    if (pay) setPaying(true);
  };

  const remove = async (line) => {
    const cooked = line.kind === 'food' && line.status !== 'new';
    const qty = line.unit === 'kg' ? line.qty : 1;
    const warning = cooked ? ' It is already being made, so it will be counted as waste.' : '';
    if (!confirm(`Take ${line.unit === 'kg' ? shown(line) : '1 ×'} ${line.name} off the bill?${warning}`)) return;
    let result;
    const body = { lineId: line.id, qty };
    if (await attempt(async () => (result = await api(`/bills/${billId}/cancel`, { method: 'POST', body })), 'Removed')) {
      if (result.voided) return go('pos');
      await bill.reload();
    }
  };
  const cancelBill = async () => {
    if (!confirm('Cancel this whole bill? Food already being made will be counted as waste.')) return;
    if (await attempt(() => api(`/bills/${billId}/cancel`, { method: 'POST', body: {} }), 'Bill cancelled')) go('pos');
  };
  const served = async (orderId) => {
    await attempt(() => api(`/orders/${orderId}/status`, { method: 'PATCH', body: { status: 'done', from: 'ready' } }));
    await bill.reload();
  };
  const moveTable = async (value) => {
    if (!value) return;
    if (await attempt(() => api(`/bills/${billId}`, { method: 'PATCH', body: { tableId: Number(value) } }), 'Table changed')) {
      await bill.reload();
    }
  };

  const rounds = current ? [...new Set(current.lines.map((l) => l.orderId))] : [];
  const freeTables = floor.data?.tables.filter((t) => !t.bill) || [];

  const actions = (compact) =>
    lines.length
      ? dineIn
        ? html`<${Button} class="primary ${compact ? '' : 'huge'}" onClick=${() => send(false)}>${hasFood ? 'Send to kitchen ✓' : 'Add to bill ✓'}<//>`
        : takesMoney
          ? html`<${Button} class="green ${compact ? '' : 'huge'}" onClick=${() => send(true)}>Charge ›<//>
              ${!compact && html`<${Button} class="grow" onClick=${() => send(false)}>Save, pay later<//>`}`
          : html`<${Button} class="primary ${compact ? '' : 'huge'}" onClick=${() => send(false)}>Send ✓<//>`
      : current && current.status === 'open' && takesMoney
        ? html`<${Button} class="green ${compact ? '' : 'huge'}" onClick=${() => { setPanel(false); setPaying(true); }}>Take payment<//>`
        : null;

  const basket = html`
    ${lines.length > 0 &&
    html`<section class="card">
      <h3>New items</h3>
      <ul class="cart-lines">
        ${lines.map(
          (l) => html`<li key=${l.item.id}>
            <span>${l.item.name}<small>${money(Math.round(l.item.price * l.qty))}</small></span>
            <div class="stepper">
              <button type="button" aria-label="Less ${l.item.name}" onClick=${() => change(l.item.id, l.item.unit === 'kg' ? -l.qty : -1)}>−</button>
              <b>${l.item.unit === 'kg' ? `${amount(l.qty)} kg` : l.qty}</b>
              ${l.item.unit !== 'kg' && html`<button type="button" aria-label="More ${l.item.name}" onClick=${() => change(l.item.id, 1)}>＋</button>`}
            </div>
          </li>`
        )}
      </ul>
      ${hasFood && html`<${Field} label="Note for the kitchen"><input value=${note} maxlength="200" onInput=${(e) => setNote(e.target.value)} placeholder="e.g. less spicy" /><//>`}
      ${!billId && dineIn && html`<${Field} label="How many guests? (optional)"><input type="number" min="1" max="200" inputmode="numeric" value=${guests} onInput=${(e) => setGuests(e.target.value)} /><//>`}
      <div class="sum"><b>New items</b><b>${money(added)}</b></div>
      <div class="row">${actions(false)}</div>
    </section>`}
    ${current && current.lines.length > 0 &&
    html`<section class="card">
      <h3>On the bill</h3>
      ${rounds.map((orderId) => {
        const list = current.lines.filter((l) => l.orderId === orderId);
        const status = list[0].status;
        const food = list.some((l) => l.kind === 'food');
        return html`<div class="round" key=${orderId}>
          ${food && open &&
          html`<p class="row">
            <${Badge} tone=${TICKET[status][0]}>${TICKET[status][1]}<//>
            ${status === 'ready' && html`<${Button} class="green" onClick=${() => served(orderId)}>Served ✓<//>`}
          </p>`}
          <ul class="cart-lines">
            ${list.map(
              (l) => html`<li key=${l.id}>
                <span>${shown(l)} ${l.name}</span>
                <b>${money(Math.round(l.price * l.qty))}</b>
                ${open && takesMoney && html`<button type="button" class="icon-btn" aria-label="Remove ${l.name}" onClick=${() => remove(l)}>✕</button>`}
              </li>`
            )}
          </ul>
        </div>`;
      })}
      <div class="sum">
        ${current.roundOff !== 0 && html`<span>Round off</span><span>${money(current.roundOff)}</span>`}
        <b class="due">Total${current.tax > 0 ? ' with GST' : ''}</b><b class="due">${money(current.payable)}</b>
      </div>
      <div class="row">
        ${!lines.length && actions(false)}
        <${Button} class="grow" onClick=${() => { setPanel(false); setInvoice({ fresh: false }); }}>🧾 ${open ? 'Show bill' : 'Invoice'}<//>
      </div>
      ${open &&
      html`<div class="row">
        ${dineIn && freeTables.length > 0 &&
        html`<select class="move" aria-label="Move to another table" value="" onChange=${(e) => moveTable(e.target.value)}>
          <option value="">Move to table…</option>
          ${freeTables.map((t) => html`<option value=${t.id}>${t.name}</option>`)}
        </select>`}
        ${takesMoney && html`<${Button} class="quiet" onClick=${cancelBill}>Cancel bill<//>`}
      </div>`}
    </section>`}
    ${!lines.length && !current && html`<p class="card muted">Tap items to add them.</p>`}
  `;

  return html`
    <div class="title-row">
      <h1>${title}</h1>
      <a class="btn quiet" href="#/pos">‹ ${takesMoney ? 'Billing' : 'Tables'}</a>
    </div>
    ${!open && html`<p class="banner ${current.status === 'paid' ? 'good' : ''}">${current.status === 'paid' ? `✓ Paid · ${current.invoiceNo}` : 'This bill was cancelled.'}</p>`}
    <div class="till">
      <div class="picker">
        ${open &&
        html`<form class="row find" onSubmit=${enter}>
            <input ref=${searchBox} class="grow" type="search" placeholder="🔍 Find an item or scan a barcode" aria-label="Find an item or scan a barcode" value=${search} onInput=${(e) => setSearch(e.target.value)} />
            ${canScan() && html`<button type="button" class="btn" onClick=${() => setScanning(true)}>📷 Scan</button>`}
          </form>
          <${Chips} label="Category" value=${category} onChange=${setCategory}
            options=${[{ value: '', label: 'All' }, ...categories.map((c) => ({ value: c, label: c })), ...(items.some((i) => i.kind === 'packaged') ? [{ value: 'shop', label: '🛍️ Shop' }] : [])]} />
          ${!items.length && html`<p class="card">Nothing to sell yet. The owner can add dishes and shop products under More.</p>`}
          ${groups.map(
            (group) => html`<section key=${group}>
              <h2>${group}</h2>
              <div class="dish-grid">
                ${visible
                  .filter((i) => (i.kind === 'packaged' ? 'Shop' : i.category) === group)
                  .map(
                    (i) => html`<div class="dish-wrap" key=${i.id}>
                      <button type="button" class="dish ${cart[i.id] ? 'picked' : ''}" disabled=${!i.available} onClick=${() => choose(i)}>
                        <span class="pic">${i.emoji}</span>
                        <span class="name">${i.kind === 'food' && html`<${Diet} diet=${i.diet} /> `}${i.name}</span>
                        ${i.kind === 'packaged' && html`<small class=${i.stock <= 0 ? 'short' : ''}>${i.stock <= 0 ? 'Out of stock' : `${amount(i.stock)}${i.unit === 'kg' ? ' kg' : ''} left`}</small>`}
                        <span class="price">${i.available ? `${money(i.price)}${i.unit === 'kg' ? ' /kg' : ''}` : 'Sold out'}</span>
                      </button>
                      ${cart[i.id] > 0 &&
                      html`<span class="count">${i.unit === 'kg' ? `${amount(cart[i.id])}kg` : cart[i.id]}</span>
                        <button type="button" class="minus" aria-label="Remove one ${i.name}" onClick=${() => change(i.id, i.unit === 'kg' ? -cart[i.id] : -1)}>−</button>`}
                    </div>`
                  )}
              </div>
            </section>`
          )}`}
      </div>
      <aside class="side">${basket}</aside>
    </div>

    ${open && (lines.length > 0 || current) &&
    html`<div class="cart-bar till-bar">
      <button type="button" class="summary" onClick=${() => setPanel(true)}>
        ${lines.length
          ? html`<b>${amount(addedCount)} new · ${money(added)}</b><span>Check items or add a note ›</span>`
          : html`<b>Bill ${money(current.payable)}</b><span>See the items ›</span>`}
      </button>
      ${actions(true)}
    </div>`}
    ${panel && html`<${Sheet} title=${title} onClose=${() => setPanel(false)}>${basket}<//>`}
    ${weighing && html`<${WeightSheet} item=${weighing} onClose=${() => setWeighing(null)} onAdd=${(kg) => { add(weighing, kg); setWeighing(null); }} />`}
    ${scanning && html`<${Scanner} onClose=${() => setScanning(false)} onCode=${scanned} />`}
    ${paying && current?.status === 'open' &&
    html`<${PaySheet}
      id=${billId}
      onClose=${() => setPaying(false)}
      onPaid=${async () => { setPaying(false); setInvoice({ fresh: true }); await bill.reload(); }}
    />`}
    ${invoice &&
    html`<${InvoiceSheet} id=${billId} role=${role} fresh=${invoice.fresh} onClose=${() => { const done = invoice.fresh; setInvoice(null); if (done) go('pos'); }} />`}
  `;
}
