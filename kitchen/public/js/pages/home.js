// Today at a glance, and what needs doing.
import { html, useData, money, amount, niceDay, Loading } from '../ui.js';

// Shown to the owner until the first dish is on the menu.
const FIRST_STEPS = [
  ['settings', '1. Add your business name, UPI ID and GST'],
  ['menu', '2. Put your dishes on the menu'],
  ['stock', '3. List what is in your store room, then add recipes'],
  ['team', '4. Give your counter and kitchen staff their own PINs'],
];

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function Home({ me }) {
  const { data, error, reload } = useData('/home', 10000);
  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;

  const hour = new Date().getHours();
  const hello = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const { open, unpaid, low, expiring, tables, parties } = data;
  const alerts = [
    ...parties.map((p) => ({
      tone: 'amber',
      icon: '🎉',
      text: `Party order for ${p.name} ${p.eventDate === data.today ? 'is today' : `on ${niceDay(p.eventDate)}`}`,
      to: `parties?id=${p.id}`,
    })),
    open.pending && { tone: 'amber', icon: '🌐', text: `${plural(open.pending, 'online order')} waiting to be accepted`, to: 'orders' },
    open.late && { tone: 'red', icon: '⏰', text: `${plural(open.late, 'order')} running late`, to: 'kitchen' },
    unpaid.n && { tone: 'amber', icon: '💰', text: `${plural(unpaid.n, 'finished order')} not paid · ${money(unpaid.total)}`, to: 'orders' },
    low.length && { tone: 'red', icon: '📦', text: `Running low: ${low.map((i) => `${i.name} (${amount(i.qty)} ${i.unit})`).join(', ')}`, to: 'stock' },
    expiring.length && {
      tone: 'amber',
      icon: '🗓️',
      text: `Use soon: ${expiring.map((i) => `${i.name} (${i.expiry < data.today ? 'expired' : niceDay(i.expiry, { day: 'numeric', month: 'short' })})`).join(', ')}`,
      to: 'stock',
    },
  ].filter(Boolean);

  return html`
    <h1>${hello}, ${me.user.name} 👋</h1>
    <p class="muted">${niceDay(data.today, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
    ${me.user.role === 'owner' && data.dishes === 0 &&
    html`<section class="card">
      <h3>Get started</h3>
      <ul class="alerts">
        ${FIRST_STEPS.map(([to, text]) => html`<li key=${to}><a class="amber" href="#/${to}"><b>${text}</b><i aria-hidden="true">›</i></a></li>`)}
      </ul>
    </section>`}
    <a class="btn primary huge" href="#/new">＋ New order</a>
    <div class="stats">
      <a class="stat" href="#/orders"><span>Sales today</span><b>${money(data.sales)}</b></a>
      <a class="stat" href="#/orders"><span>Orders today</span><b>${data.orders}</b></a>
      <a class="stat" href="#/kitchen"><span>In the kitchen</span><b>${open.cooking}</b></a>
      <a class="stat" href="#/kitchen"><span>Ready to hand over</span><b>${open.ready}</b></a>
      ${tables.total > 0 && html`<a class="stat" href="#/pos"><span>Tables in use</span><b>${tables.busy} of ${tables.total}</b></a>`}
    </div>
    <h2>Needs your attention</h2>
    ${alerts.length
      ? html`<ul class="alerts">
          ${alerts.map(
            (a) => html`<li key=${a.text}>
              <a class=${a.tone} href="#/${a.to}"><span aria-hidden="true">${a.icon}</span><b>${a.text}</b><i aria-hidden="true">›</i></a>
            </li>`
          )}
        </ul>`
      : html`<p class="card all-good">🎉 All good. Nothing needs attention right now.</p>`}
  `;
}
