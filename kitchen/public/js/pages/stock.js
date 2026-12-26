// Stock room: what is on the shelf, what to buy, and from whom.
import {
  html, useState, useData, api, attempt, money, amount, toPaise, niceDay, whatsappLink, toast,
  Button, Sheet, Chips, Field, Toggle, Badge, Empty, Loading,
} from '../ui.js';

const UNITS = ['kg', 'g', 'l', 'ml', 'pcs', 'packet'];

// Enough to get back to twice the alert level.
const suggestion = (item) => {
  const need = Math.max(item.minQty * 2 - item.qty, item.minQty, 1);
  return ['pcs', 'packet', 'g', 'ml'].includes(item.unit) ? Math.ceil(need) : Math.ceil(need * 2) / 2;
};

function badges(item) {
  return html`
    ${item.qty <= 0 ? html`<${Badge} tone="red">✖ Out<//>` : item.low && html`<${Badge} tone="red">⚠ Low<//>`}
    ${item.expired && html`<${Badge} tone="red">🗓 Expired<//>`}
    ${item.expiring && html`<${Badge} tone="amber">🗓 Use by ${niceDay(item.expiry, { day: 'numeric', month: 'short' })}<//>`}
  `;
}

function ItemForm({ item, suppliers, onSaved }) {
  const [form, setForm] = useState({
    name: item?.name || '',
    unit: item?.unit || 'kg',
    qty: '',
    minQty: item ? String(item.minQty) : '',
    cost: item ? String(Math.round(item.cost) / 100) : '',
    expiry: item?.expiry || '',
    supplierId: item?.supplierId || '',
    packing: Boolean(item?.packing),
  });
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const body = () => ({
    name: form.name,
    unit: form.unit,
    qty: Number(form.qty || 0),
    minQty: Number(form.minQty || 0),
    cost: toPaise(form.cost),
    expiry: form.expiry || null,
    supplierId: Number(form.supplierId) || null,
    packing: form.packing,
  });
  const save = async (event) => {
    event.preventDefault();
    const work = item
      ? () => api(`/items/${item.id}`, { method: 'PUT', body: body() })
      : () => api('/items', { method: 'POST', body: body() });
    if (await attempt(work, 'Saved')) onSaved();
  };
  const remove = async () => {
    if (!confirm(`Remove ${item.name} from the stock list?`)) return;
    if (await attempt(() => api(`/items/${item.id}`, { method: 'PUT', body: { ...body(), active: false } }), 'Removed')) {
      onSaved(true);
    }
  };
  return html`<form onSubmit=${save}>
    <${Field} label="Item name"><input required value=${form.name} onInput=${set('name')} maxlength="60" /><//>
    ${!item &&
    html`<div class="two">
      <${Field} label="Measured in">
        <select value=${form.unit} onChange=${set('unit')}>${UNITS.map((u) => html`<option>${u}</option>`)}</select>
      <//>
      <${Field} label="In stock now"><input type="number" min="0" step="any" value=${form.qty} onInput=${set('qty')} /><//>
    </div>`}
    <div class="two">
      <${Field} label="Warn me below (${form.unit})"><input type="number" min="0" step="any" value=${form.minQty} onInput=${set('minQty')} /><//>
      <${Field} label="Cost per ${form.unit} (₹)"><input type="number" min="0" step="any" value=${form.cost} onInput=${set('cost')} /><//>
    </div>
    <div class="two">
      <${Field} label="Expiry date"><input type="date" value=${form.expiry} onInput=${set('expiry')} /><//>
      <${Field} label="Supplier">
        <select value=${form.supplierId} onChange=${set('supplierId')}>
          <option value="">—</option>
          ${suppliers.map((s) => html`<option value=${s.id}>${s.name}</option>`)}
        </select>
      <//>
    </div>
    <${Toggle} on=${form.packing} onChange=${(packing) => setForm({ ...form, packing })} label="Packing material" />
    <p class="muted">Turn on for boxes and bags. They are not used up by food served at a table.</p>
    <div class="row">
      <${Button} type="submit" class="primary grow">Save<//>
      ${item && html`<${Button} class="danger" onClick=${remove}>Remove<//>`}
    </div>
  </form>`;
}

const MOVE_NAMES = { open: 'Starting stock', buy: 'Bought', use: 'Used', waste: 'Wasted', count: 'Count corrected', return: 'Returned by customer' };

function History({ item }) {
  const { data } = useData(`/items/${item.id}/history`);
  if (!data) return html`<p class="loading">Loading…</p>`;
  if (!data.length) return html`<p class="muted">No history yet.</p>`;
  return html`<ul class="list">
    ${data.map(
      (m) => html`<li key=${m.id}>
        <span>${MOVE_NAMES[m.kind]}${m.orderNumber ? ` · order #${m.orderNumber}` : ''}${m.note ? ` · ${m.note}` : ''}</span>
        <b>${m.qty > 0 ? '+' : ''}${amount(m.qty)} ${item.unit}</b>
        <small>${niceDay(m.day)}</small>
      </li>`
    )}
  </ul>`;
}

function ItemSheet({ item, role, suppliers, onClose, reload }) {
  const manage = role !== 'kitchen';
  const canEdit = role === 'owner' || role === 'counter';
  const [tab, setTab] = useState('waste');
  const [qty, setQty] = useState('');
  const [note, setNote] = useState('');

  const act = async (path, message) => {
    if (qty === '') return toast('Enter a quantity', { kind: 'error' });
    if (await attempt(() => api(`/items/${item.id}/${path}`, { method: 'POST', body: { qty: Number(qty), note } }), message)) {
      await reload();
      onClose();
    }
  };

  return html`<${Sheet} title=${item.name} onClose=${onClose}>
    <p class="big-number">${amount(item.qty)} <small>${item.unit} in stock</small></p>
    <p>${badges(item)}</p>
    ${manage &&
    html`<${Chips}
      label="Action"
      value=${tab}
      onChange=${(v) => { setTab(v); setQty(''); setNote(''); }}
      options=${[{ value: 'waste', label: 'Wasted' }, { value: 'count', label: 'Correct count' }, ...(canEdit ? [{ value: 'edit', label: 'Edit' }] : []), { value: 'history', label: 'History' }]}
    />`}
    ${(tab === 'waste' || tab === 'count') &&
    html`<${Field} label=${tab === 'waste' ? `How much was wasted? (${item.unit})` : `How much is on the shelf? (${item.unit})`}>
        <input type="number" min="0" step="any" inputmode="decimal" value=${qty} onInput=${(e) => setQty(e.target.value)} />
      <//>
      <${Field} label="Reason (optional)"><input value=${note} maxlength="120" onInput=${(e) => setNote(e.target.value)} /><//>
      <${Button} class="primary huge" onClick=${() => act(tab, tab === 'waste' ? 'Wastage saved' : 'Count updated')}>Save<//>`}
    ${tab === 'edit' && html`<${ItemForm} item=${item} suppliers=${suppliers} onSaved=${(removed) => { reload(); if (removed) onClose(); }} />`}
    ${tab === 'history' && html`<${History} item=${item} />`}
  <//>`;
}

function PurchaseSheet({ items, suppliers, onClose, reload }) {
  const blank = { itemId: '', qty: '', paid: '', expiry: '' };
  const [lines, setLines] = useState([blank]);
  const [supplierId, setSupplierId] = useState('');
  const [fromCash, setFromCash] = useState(false);
  const set = (i, key) => (e) => setLines(lines.map((l, n) => (n === i ? { ...l, [key]: e.target.value } : l)));
  const total = lines.reduce((n, l) => n + toPaise(l.paid), 0);

  const save = async () => {
    const filled = lines.filter((l) => l.itemId || l.qty || l.paid);
    if (!filled.length || filled.some((l) => !l.itemId || !(Number(l.qty) > 0) || l.paid === '')) {
      return toast('Fill in item, quantity and amount for each line', { kind: 'error' });
    }
    const body = {
      supplierId: Number(supplierId) || null,
      fromCash,
      lines: filled.map((l) => ({ itemId: Number(l.itemId), qty: Number(l.qty), amount: toPaise(l.paid), expiry: l.expiry || null })),
    };
    if (await attempt(() => api('/purchases', { method: 'POST', body }), 'Stock added')) {
      await reload();
      onClose();
    }
  };

  return html`<${Sheet} title="Record a purchase" onClose=${onClose}>
    <${Field} label="Supplier">
      <select value=${supplierId} onChange=${(e) => setSupplierId(e.target.value)}>
        <option value="">—</option>
        ${suppliers.map((s) => html`<option value=${s.id}>${s.name}</option>`)}
      </select>
    <//>
    ${lines.map((line, i) => {
      const unit = items.find((x) => x.id === Number(line.itemId))?.unit;
      return html`<fieldset class="card" key=${i}>
        <${Field} label="Item">
          <select value=${line.itemId} onChange=${set(i, 'itemId')}>
            <option value="">Choose…</option>
            ${items.map((x) => html`<option value=${x.id}>${x.name}</option>`)}
          </select>
        <//>
        <div class="two">
          <${Field} label="Quantity ${unit ? `(${unit})` : ''}"><input type="number" min="0" step="any" inputmode="decimal" value=${line.qty} onInput=${set(i, 'qty')} /><//>
          <${Field} label="Amount paid (₹)"><input type="number" min="0" step="any" inputmode="decimal" value=${line.paid} onInput=${set(i, 'paid')} /><//>
        </div>
        <${Field} label="Expiry date (optional)"><input type="date" value=${line.expiry} onInput=${set(i, 'expiry')} /><//>
      </fieldset>`;
    })}
    <${Button} onClick=${() => setLines([...lines, blank])}>＋ Another item<//>
    <${Toggle} on=${fromCash} onChange=${setFromCash} label="Paid from the cash drawer" />
    <${Button} class="primary huge" onClick=${save}>Save purchase ${total ? `· ${money(total)}` : ''}<//>
  <//>`;
}

function SupplierSheet({ supplier, onClose, reload }) {
  const [name, setName] = useState(supplier.name || '');
  const [phone, setPhone] = useState(supplier.phone || '');
  const save = async (active = true) => {
    const body = { name, phone, active };
    const work = supplier.id
      ? () => api(`/suppliers/${supplier.id}`, { method: 'PUT', body })
      : () => api('/suppliers', { method: 'POST', body });
    if (await attempt(work, active ? 'Saved' : 'Removed')) {
      await reload();
      onClose();
    }
  };
  return html`<${Sheet} title=${supplier.id ? 'Edit supplier' : 'New supplier'} onClose=${onClose}>
    <${Field} label="Name"><input value=${name} maxlength="60" onInput=${(e) => setName(e.target.value)} /><//>
    <${Field} label="WhatsApp number"><input type="tel" value=${phone} onInput=${(e) => setPhone(e.target.value)} /><//>
    <div class="row">
      <${Button} class="primary grow" onClick=${() => save()}>Save<//>
      ${supplier.id && html`<${Button} class="danger" onClick=${() => confirm(`Remove ${supplier.name}?`) && save(false)}>Remove<//>`}
    </div>
  <//>`;
}

function ToBuy({ items, suppliers, businessName }) {
  const low = items.filter((i) => i.low);
  if (!low.length) return html`<${Empty} icon="🎉" title="Nothing to buy"><p class="muted">Items below their warning level appear here.</p><//>`;
  const groups = [...suppliers, { id: null, name: 'No supplier set' }]
    .map((s) => ({ supplier: s, items: low.filter((i) => (i.supplierId || null) === s.id) }))
    .filter((g) => g.items.length);
  return groups.map(({ supplier, items: list }) => {
    const message = [
      `Hello, this is ${businessName}. Please send:`,
      ...list.map((i) => `• ${i.name} — ${amount(suggestion(i))} ${i.unit}`),
      'Thank you!',
    ].join('\n');
    return html`<section class="card" key=${supplier.id}>
      <h3>${supplier.name}</h3>
      <ul class="list">
        ${list.map((i) => html`<li key=${i.id}><span>${i.name} <small>(${amount(i.qty)} ${i.unit} left)</small></span><b>${amount(suggestion(i))} ${i.unit}</b></li>`)}
      </ul>
      <a class="btn green" target="_blank" rel="noopener" href=${whatsappLink(supplier.phone, message)}>💬 Send on WhatsApp</a>
    </section>`;
  });
}

export function Stock({ me }) {
  const role = me.user.role;
  const manage = role !== 'kitchen';
  const canEdit = role === 'owner' || role === 'counter';
  const stock = useData('/stock', 20000);
  const suppliers = useData(manage ? '/suppliers' : null);
  const [tab, setTab] = useState('items');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState(null);
  const [adding, setAdding] = useState(false);
  const [buying, setBuying] = useState(false);
  const [supplier, setSupplier] = useState(null);

  if (!stock.data) return html`<${Loading} error=${stock.error} retry=${stock.reload} />`;
  const items = stock.data.items;
  const list = suppliers.data || [];
  const open = items.find((i) => i.id === openId);
  const lowCount = items.filter((i) => i.low).length;
  // Problems first.
  const rank = (i) => (i.qty <= 0 ? 0 : i.expired ? 1 : i.low ? 2 : i.expiring ? 3 : 4);
  const shown = items
    .filter((i) => i.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));

  return html`
    <div class="title-row">
      <h1>Stock</h1>
      ${manage &&
      html`<div class="row">
        ${canEdit && html`<${Button} onClick=${() => setAdding(true)}>＋ Item<//>`}
        <${Button} class="primary" disabled=${!items.length} onClick=${() => setBuying(true)}>🛒 Purchase<//>
      </div>`}
    </div>
    ${manage &&
    html`<${Chips}
      label="View"
      value=${tab}
      onChange=${setTab}
      options=${[{ value: 'items', label: 'Items' }, { value: 'buy', label: `To buy${lowCount ? ` (${lowCount})` : ''}` }, { value: 'suppliers', label: 'Suppliers' }]}
    />`}

    ${tab === 'items' &&
    html`<input class="search" type="search" placeholder="🔍 Find an item" aria-label="Find an item" value=${search} onInput=${(e) => setSearch(e.target.value)} />
      ${!items.length && html`<${Empty} icon="📦" title="No stock items yet"><p class="muted">Add what you keep in your store room.</p><//>`}
      <ul class="rows">
        ${shown.map(
          (i) => html`<li key=${i.id}>
            <button type="button" class="row-main" onClick=${() => setOpenId(i.id)}>
              <span class="grow"><b>${i.name}</b><span>${badges(i)}</span></span>
              <b class="qty ${i.low ? 'red' : ''}">${amount(i.qty)} <small>${i.unit}</small></b>
              <i aria-hidden="true">›</i>
            </button>
          </li>`
        )}
      </ul>`}
    ${tab === 'buy' && html`<${ToBuy} items=${items} suppliers=${list} businessName=${me.settings.businessName} />`}
    ${tab === 'suppliers' &&
    html`${canEdit && html`<${Button} onClick=${() => setSupplier({})}>＋ Supplier<//>`}
      <ul class="rows">
        ${list.map(
          (s) => html`<li key=${s.id}><button type="button" class="row-main" disabled=${!canEdit} onClick=${() => setSupplier(s)}>
            <span class="grow"><b>${s.name}</b><small>${s.phone || 'No number yet'}</small></span><i aria-hidden="true">›</i>
          </button></li>`
        )}
      </ul>`}

    ${open && html`<${ItemSheet} key=${open.id} item=${open} role=${role} suppliers=${list} reload=${stock.reload} onClose=${() => setOpenId(null)} />`}
    ${adding &&
    html`<${Sheet} title="New stock item" onClose=${() => setAdding(false)}>
      <${ItemForm} suppliers=${list} onSaved=${() => { stock.reload(); setAdding(false); }} />
    <//>`}
    ${buying && html`<${PurchaseSheet} items=${items} suppliers=${list} reload=${stock.reload} onClose=${() => setBuying(false)} />`}
    ${supplier && html`<${SupplierSheet} supplier=${supplier} reload=${suppliers.reload} onClose=${() => setSupplier(null)} />`}
  `;
}
