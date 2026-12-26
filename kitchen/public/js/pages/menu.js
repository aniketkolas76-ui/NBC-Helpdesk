// Menu: prices, sold-out switches, recipes and brands.
import {
  html, useState, useData, api, attempt, money, toPaise, toast,
  Button, Sheet, Chips, Field, Toggle, Badge, Diet, Empty, Loading,
} from '../ui.js';

const PICTURES = ['🍛', '🥘', '🍗', '🍚', '🫓', '🌯', '🍔', '🍕', '🍟', '🥗', '🍜', '🥟', '🍳', '🥪', '🍮', '🍰', '🥤', '☕'];

// Recipes are typed in grams and millilitres but stored in the stock item's unit.
const smallUnit = (unit) => ({ kg: ['g', 1000], l: ['ml', 1000] })[unit] || [unit, 1];
const round = (n) => Math.round(n * 1000) / 1000;

// Food cost above 40% of the price leaves little to earn.
function profitBadge(dish) {
  if (!dish.recipe?.length) return html`<${Badge}>No recipe<//>`;
  const percent = dish.price ? Math.round((dish.cost / dish.price) * 100) : 100;
  return html`<${Badge} tone=${percent > 40 ? 'amber' : 'green'}>
    ${percent > 40 ? '⚠ Thin margin' : '✓ Earns well'} · cost ${money(dish.cost)}
  <//>`;
}

function DishSheet({ dish, brands, items, onClose, reload }) {
  const [form, setForm] = useState({
    name: dish.name || '',
    price: dish.price !== undefined ? String(dish.price / 100) : '',
    outletPrice: dish.outletPrice != null ? String(dish.outletPrice / 100) : '',
    brandId: dish.brandId || brands[0]?.id,
    category: dish.category || '',
    diet: dish.diet || 'veg',
    emoji: dish.emoji || '🍛',
  });
  const [recipe, setRecipe] = useState(() =>
    (dish.recipe || []).map((r) => {
      const item = items.find((i) => i.id === r.itemId);
      return { itemId: r.itemId, qty: String(round(r.qty * smallUnit(item?.unit)[1])) };
    })
  );
  const set = (key) => (e) => setForm({ ...form, [key]: e.target.value });
  const setRow = (i, key, value) => setRecipe(recipe.map((r, n) => (n === i ? { ...r, [key]: value } : r)));
  const stored = (row) => {
    const item = items.find((i) => i.id === Number(row.itemId));
    return item ? { item, qty: Number(row.qty || 0) / smallUnit(item.unit)[1] } : null;
  };
  const cost = Math.round(recipe.reduce((n, row) => n + (stored(row)?.qty * stored(row)?.item.cost || 0), 0));
  const price = toPaise(form.price);

  const save = async (active = true) => {
    if (!form.name.trim() || form.price === '') return toast('Enter a name and a price', { kind: 'error' });
    const filled = recipe.filter((r) => r.itemId || r.qty);
    if (filled.some((r) => !r.itemId || !(Number(r.qty) > 0))) {
      return toast('Choose an ingredient and amount on every recipe line', { kind: 'error' });
    }
    const body = {
      ...form,
      brandId: Number(form.brandId),
      price,
      outletPrice: form.outletPrice === '' ? null : toPaise(form.outletPrice),
      active,
      recipe: filled.map((r) => ({ itemId: Number(r.itemId), qty: stored(r).qty })),
    };
    const work = dish.id
      ? () => api(`/dishes/${dish.id}`, { method: 'PUT', body })
      : () => api('/dishes', { method: 'POST', body });
    if (await attempt(work, active ? 'Saved' : 'Removed from menu')) {
      await reload();
      onClose();
    }
  };

  return html`<${Sheet} title=${dish.id ? 'Edit dish' : 'New dish'} onClose=${onClose}>
    <${Field} label="Dish name"><input value=${form.name} maxlength="60" onInput=${set('name')} /><//>
    <div class="two">
      <${Field} label="Price (₹)"><input type="number" min="0" step="any" inputmode="decimal" value=${form.price} onInput=${set('price')} /><//>
      <${Field} label="Category"><input value=${form.category} maxlength="30" placeholder="e.g. Curries" onInput=${set('category')} /><//>
    </div>
    <${Field} label="Restaurant price (₹), if different" hint="Leave empty to charge the same price at the table.">
      <input type="number" min="0" step="any" inputmode="decimal" value=${form.outletPrice} onInput=${set('outletPrice')} />
    <//>
    <${Field} label="Brand">
      <select value=${form.brandId} onChange=${set('brandId')}>${brands.map((b) => html`<option value=${b.id}>${b.name}</option>`)}</select>
    <//>
    <p class="label">Food type</p>
    <${Chips} label="Food type" value=${form.diet} onChange=${(diet) => setForm({ ...form, diet })}
      options=${[{ value: 'veg', label: '🟢 Veg' }, { value: 'egg', label: '🟡 Egg' }, { value: 'nonveg', label: '🔴 Non-veg' }]} />
    <p class="label">Picture</p>
    <${Chips} label="Picture" value=${form.emoji} onChange=${(emoji) => setForm({ ...form, emoji })}
      options=${PICTURES.map((p) => ({ value: p, label: p }))} />

    <h3>Recipe for one plate</h3>
    <p class="muted">Stock reduces by these amounts when the dish is cooked.</p>
    ${recipe.map((row, i) => {
      const item = items.find((x) => x.id === Number(row.itemId));
      return html`<div class="recipe-row" key=${i}>
        <select aria-label="Ingredient" value=${row.itemId} onChange=${(e) => setRow(i, 'itemId', e.target.value)}>
          <option value="">Ingredient…</option>
          ${items.map((x) => html`<option value=${x.id}>${x.name}</option>`)}
        </select>
        <input type="number" min="0" step="any" inputmode="decimal" aria-label="Amount" value=${row.qty} onInput=${(e) => setRow(i, 'qty', e.target.value)} />
        <span>${item ? smallUnit(item.unit)[0] : ''}</span>
        <button type="button" class="icon-btn" aria-label="Remove ingredient" onClick=${() => setRecipe(recipe.filter((_, n) => n !== i))}>✕</button>
      </div>`;
    })}
    <${Button} disabled=${!items.length} onClick=${() => setRecipe([...recipe, { itemId: '', qty: '' }])}>＋ Ingredient<//>
    ${!items.length && html`<p class="muted">Add stock items first to build recipes.</p>`}
    ${cost > 0 &&
    price > 0 &&
    html`<p class="card">Ingredients cost <b>${money(cost)}</b> · you keep <b>${money(price - cost)}</b> per plate (${Math.round(((price - cost) / price) * 100)}%) before app commission.</p>`}
    <div class="row">
      <${Button} class="primary grow" onClick=${() => save()}>Save<//>
      ${dish.id && html`<${Button} class="danger" onClick=${() => confirm(`Remove ${dish.name} from the menu?`) && save(false)}>Remove<//>`}
    </div>
  <//>`;
}

const NEW_BRAND = { name: '', emoji: '🍽️', inRestaurant: true, inDelivery: true };

function BrandSheet({ brands, onClose, reload }) {
  const [editing, setEditing] = useState(NEW_BRAND);
  const save = async (brand, active = true) => {
    const body = { name: brand.name, emoji: brand.emoji, inRestaurant: brand.inRestaurant, inDelivery: brand.inDelivery, active };
    const work = brand.id
      ? () => api(`/brands/${brand.id}`, { method: 'PUT', body })
      : () => api('/brands', { method: 'POST', body });
    if (await attempt(work, active ? 'Saved' : 'Brand removed')) {
      await reload();
      setEditing(NEW_BRAND);
    }
  };
  return html`<${Sheet} title="Brands" onClose=${onClose}>
    <p class="muted">Run several food brands from one kitchen. Each dish belongs to one.</p>
    <ul class="rows">
      ${brands.map(
        (b) => html`<li key=${b.id}><button type="button" class="row-main" onClick=${() => setEditing(b)}>
          <span class="grow"><b>${b.emoji} ${b.name}</b></span><i aria-hidden="true">Edit ›</i>
        </button></li>`
      )}
    </ul>
    <h3>${editing.id ? 'Edit brand' : 'Add a brand'}</h3>
    <${Field} label="Brand name"><input value=${editing.name} maxlength="40" onInput=${(e) => setEditing({ ...editing, name: e.target.value })} /><//>
    <${Chips} label="Brand picture" value=${editing.emoji} onChange=${(emoji) => setEditing({ ...editing, emoji })}
      options=${['🍽️', ...PICTURES.slice(0, 11)].map((p) => ({ value: p, label: p }))} />
    <div class="row">
      <${Toggle} on=${editing.inRestaurant} onChange=${(inRestaurant) => setEditing({ ...editing, inRestaurant })} label="Sold in the restaurant" />
      <${Toggle} on=${editing.inDelivery} onChange=${(inDelivery) => setEditing({ ...editing, inDelivery })} label="Sold for delivery and online" />
    </div>
    <div class="row">
      <${Button} class="primary grow" onClick=${() => save(editing)}>Save brand<//>
      ${editing.id && brands.length > 1 &&
      html`<${Button} class="danger" onClick=${() => confirm(`Remove ${editing.name} and hide its dishes?`) && save(editing, false)}>Remove<//>`}
    </div>
  <//>`;
}

export function Menu({ me }) {
  const role = me.user.role;
  const owner = role === 'owner';
  const menu = useData('/menu', 20000);
  const stock = useData(owner ? '/stock' : null);
  const [brand, setBrand] = useState(0);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState(null);
  const [brandsOpen, setBrandsOpen] = useState(false);

  if (!menu.data) return html`<${Loading} error=${menu.error} retry=${menu.reload} />`;
  const { brands, dishes } = menu.data;
  const shown = dishes.filter(
    (d) => (!brand || d.brandId === brand) && d.name.toLowerCase().includes(search.trim().toLowerCase())
  );
  const categories = [...new Set(shown.map((d) => d.category))];

  const setAvailable = async (dish, available) => {
    await attempt(
      () => api(`/dishes/${dish.id}/available`, { method: 'PATCH', body: { available } }),
      `${dish.name} is ${available ? 'back on sale' : 'sold out'}`
    );
    await menu.reload();
  };

  return html`
    <div class="title-row">
      <h1>${role === 'kitchen' ? 'Sold out' : 'Menu'}</h1>
      ${owner &&
      html`<div class="row">
        <${Button} onClick=${() => setBrandsOpen(true)}>Brands<//>
        <${Button} class="primary" disabled=${!brands.length} onClick=${() => setEditing({})}>＋ Dish<//>
      </div>`}
    </div>
    <p class="muted">Switch a dish off when it runs out.</p>
    <input class="search" type="search" placeholder="🔍 Find a dish" aria-label="Find a dish" value=${search} onInput=${(e) => setSearch(e.target.value)} />
    ${brands.length > 1 &&
    html`<${Chips} label="Brand" value=${brand} onChange=${setBrand}
      options=${[{ value: 0, label: 'All' }, ...brands.map((b) => ({ value: b.id, label: `${b.emoji} ${b.name}` }))]} />`}
    ${!dishes.length && html`<${Empty} icon="🍛" title="No dishes yet">${owner && html`<p class="muted">Tap “＋ Dish” to add your first one.</p>`}<//>`}
    ${categories.map(
      (category) => html`<section key=${category}>
        <h2>${category}</h2>
        <ul class="rows">
          ${shown
            .filter((d) => d.category === category)
            .map(
              (d) => html`<li key=${d.id} class=${d.available ? '' : 'off'}>
                <button type="button" class="row-main" disabled=${!owner} onClick=${() => setEditing(d)}>
                  <span class="pic">${d.emoji}</span>
                  <span class="grow">
                    <b><${Diet} diet=${d.diet} /> ${d.name}</b>
                    ${role !== 'kitchen' && html`<span>${money(d.price)} ${owner && profitBadge(d)}</span>`}
                  </span>
                </button>
                <${Toggle} on=${d.available} onChange=${(v) => setAvailable(d, v)} label=${d.available ? 'On sale' : 'Sold out'} />
              </li>`
            )}
        </ul>
      </section>`
    )}
    ${editing && stock.data &&
    html`<${DishSheet} dish=${editing} brands=${brands} items=${stock.data.items} reload=${menu.reload} onClose=${() => setEditing(null)} />`}
    ${brandsOpen && html`<${BrandSheet} brands=${brands} reload=${menu.reload} onClose=${() => setBrandsOpen(false)} />`}
  `;
}
