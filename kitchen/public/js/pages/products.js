// Packaged goods sold at the counter.
import {
  html, useState, useData, api, attempt, money, amount, toPaise, toast,
  Button, Sheet, Chips, Field, Empty, Loading,
} from '../ui.js';
import { Scanner, canScan, useKeyboardScanner } from '../scan.js';

const PICTURES = ['🛍️', '💧', '🥤', '🍟', '🍪', '🫙', '🥨', '🍫', '🍞', '🧁', '🍯', '🌶️'];

function ProductSheet({ product, suppliers, onClose, reload }) {
  const isNew = !product.id;
  const [form, setForm] = useState({
    name: product.name || '',
    barcode: product.barcode || '',
    price: product.price !== undefined ? String(product.price / 100) : '',
    unit: product.unit || 'pcs',
    gstRate: String(product.gstRate ?? ''),
    hsn: product.hsn || '',
    category: product.category || 'Shop',
    emoji: product.emoji || '🛍️',
    qty: '',
    minQty: product.minQty !== undefined ? String(product.minQty) : '',
    cost: product.cost !== undefined ? String(Math.round(product.cost) / 100) : '',
    expiry: product.expiry || '',
    supplierId: product.supplierId || '',
  });
  const [scanning, setScanning] = useState(false);
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const per = form.unit === 'kg' ? 'kg' : 'piece';
  useKeyboardScanner((code) => setForm((f) => ({ ...f, barcode: code })));

  const save = async (active = true) => {
    if (!form.name.trim() || !(Number(form.price) > 0)) return toast('Enter the name and the MRP', { kind: 'error' });
    const body = {
      ...form,
      price: toPaise(form.price),
      gstRate: Number(form.gstRate || 0),
      qty: Number(form.qty || 0),
      minQty: Number(form.minQty || 0),
      cost: toPaise(form.cost),
      expiry: form.expiry || null,
      supplierId: Number(form.supplierId) || null,
      active,
    };
    const work = isNew
      ? () => api('/products', { method: 'POST', body })
      : () => api(`/products/${product.id}`, { method: 'PUT', body });
    if (await attempt(work, active ? 'Saved' : 'Product removed')) {
      await reload();
      onClose();
    }
  };

  return html`<${Sheet} title=${isNew ? 'New product' : product.name} onClose=${onClose}>
    <${Field} label="Product name"><input value=${form.name} maxlength="60" onInput=${set('name')} placeholder="e.g. Mineral water 1L" /><//>
    <div class="row find">
      <div class="grow"><${Field} label="Barcode (optional)"><input value=${form.barcode} maxlength="40" inputmode="numeric" onInput=${set('barcode')} /><//></div>
      ${canScan() && html`<${Button} onClick=${() => setScanning(true)}>📷 Scan<//>`}
    </div>
    ${isNew &&
    html`<p class="label">Sold by</p>
      <${Chips} label="Sold by" value=${form.unit} onChange=${(unit) => setForm({ ...form, unit })}
        options=${[{ value: 'pcs', label: 'Piece or packet' }, { value: 'kg', label: 'Weight (kg)' }]} />`}
    <div class="two">
      <${Field} label="MRP per ${per} (₹)" hint="Includes GST."><input type="number" min="0" step="any" inputmode="decimal" value=${form.price} onInput=${set('price')} /><//>
      <${Field} label="GST %" hint="0 if not registered."><input type="number" min="0" max="40" step="any" inputmode="decimal" value=${form.gstRate} onInput=${set('gstRate')} /><//>
    </div>
    <div class="two">
      <${Field} label="HSN code (optional)"><input value=${form.hsn} maxlength="8" inputmode="numeric" onInput=${set('hsn')} /><//>
      <${Field} label="Category"><input value=${form.category} maxlength="30" onInput=${set('category')} /><//>
    </div>
    <p class="label">Picture</p>
    <${Chips} label="Picture" value=${form.emoji} onChange=${(emoji) => setForm({ ...form, emoji })} options=${PICTURES.map((p) => ({ value: p, label: p }))} />

    <h3>Stock</h3>
    <div class="two">
      ${isNew && html`<${Field} label="In stock now"><input type="number" min="0" step="any" value=${form.qty} onInput=${set('qty')} /><//>`}
      <${Field} label="Warn me below"><input type="number" min="0" step="any" value=${form.minQty} onInput=${set('minQty')} /><//>
      <${Field} label="Your cost per ${per} (₹)"><input type="number" min="0" step="any" value=${form.cost} onInput=${set('cost')} /><//>
      <${Field} label="Expiry date"><input type="date" value=${form.expiry} onInput=${set('expiry')} /><//>
    </div>
    <${Field} label="Supplier">
      <select value=${form.supplierId} onChange=${set('supplierId')}>
        <option value="">—</option>
        ${suppliers.map((s) => html`<option value=${s.id}>${s.name}</option>`)}
      </select>
    <//>
    ${!isNew && html`<p class="muted">To add new stock or correct the count, use Stock.</p>`}
    <div class="row">
      <${Button} class="primary grow" onClick=${() => save()}>Save<//>
      ${!isNew && html`<${Button} class="danger" onClick=${() => confirm(`Remove ${product.name}?`) && save(false)}>Remove<//>`}
    </div>
    ${scanning && html`<${Scanner} onClose=${() => setScanning(false)} onCode=${(barcode) => { setForm((f) => ({ ...f, barcode })); setScanning(false); }} />`}
  <//>`;
}

export function Products({ me }) {
  const owner = me.user.role === 'owner';
  const { data, error, reload } = useData('/products', 20000);
  const suppliers = useData(owner ? '/suppliers' : null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;
  const needle = search.trim().toLowerCase();
  const list = data.filter((p) => p.name.toLowerCase().includes(needle) || p.barcode === search.trim());

  return html`
    <div class="title-row">
      <h1>Shop products</h1>
      ${owner && html`<${Button} class="primary" onClick=${() => setEditing({})}>＋ Product<//>`}
    </div>
    <p class="muted">Packaged goods sold on the same bill as food.</p>
    <input class="search" type="search" placeholder="🔍 Name or barcode" aria-label="Find a product" value=${search} onInput=${(e) => setSearch(e.target.value)} />
    ${!data.length && html`<${Empty} icon="🛍️" title="No products yet">${owner && html`<p class="muted">Tap “＋ Product” to add your first one.</p>`}<//>`}
    <ul class="rows">
      ${list.map(
        (p) => html`<li key=${p.id}>
          <button type="button" class="row-main" disabled=${!owner} onClick=${() => setEditing(p)}>
            <span class="pic">${p.emoji}</span>
            <span class="grow">
              <b>${p.name}</b>
              <small>${money(p.price)}${p.unit === 'kg' ? ' /kg' : ''} · GST ${p.gstRate}%${p.barcode ? ` · ${p.barcode}` : ''}</small>
            </span>
            <b class="qty ${p.stock <= p.minQty ? 'red' : ''}">${amount(p.stock)} <small>${p.unit}</small></b>
          </button>
        </li>`
      )}
    </ul>
    ${editing && html`<${ProductSheet} product=${editing} suppliers=${suppliers.data || []} reload=${reload} onClose=${() => setEditing(null)} />`}
  `;
}
