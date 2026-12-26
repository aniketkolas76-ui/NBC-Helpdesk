// The kitchen screen: big tickets, one tap to move them on.
import {
  html, useState, useEffect, useRef, useData, api, attempt, toast, chime, soundOn, setSound,
  SOURCES, STATUS, Button, Loading,
} from '../ui.js';

// Keep a wall-mounted tablet from going to sleep.
function useWakeLock() {
  useEffect(() => {
    let lock;
    let active = true;
    const request = async () => {
      if (!active || document.visibilityState !== 'visible') return;
      try {
        lock = await navigator.wakeLock?.request('screen');
        if (!active) lock?.release();
      } catch {
        // Not supported or refused: the screen follows its normal timeout.
      }
    };
    request();
    document.addEventListener('visibilitychange', request);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', request);
      lock?.release().catch(() => {});
    };
  }, []);
}

function Ticket({ order, minutes, settings, move }) {
  const waiting = order.status !== 'ready';
  const tone = !waiting ? 'green' : minutes >= settings.lateRed ? 'red' : minutes >= settings.lateAmber ? 'amber' : 'ok';
  const label = !waiting ? '✅ Ready' : tone === 'red' ? '⏰ Late' : tone === 'amber' ? '⏳ Hurry' : '⏱';
  const back = { cooking: 'new', ready: 'cooking' }[order.status];
  return html`<article class="ticket ${tone}">
    <header>
      <b class="number">#${order.number}</b>
      <span class="where">${order.source === 'dinein' ? `Table ${order.tableName}` : SOURCES[order.source].name}${order.source === 'party' && order.tableName ? ` · ${order.tableName}` : ''}</span>
      <time>${label} ${minutes} min</time>
    </header>
    <ul>
      ${order.lines.map((l) => html`<li><b>${l.qty}×</b> ${l.name}</li>`)}
    </ul>
    ${order.note && html`<p class="note">📝 ${order.note}</p>`}
    <footer class="row">
      ${back && html`<${Button} class="back" aria-label="Move back" onClick=${() => move(order, back)}>↩<//>`}
      <${Button} class="grow ${order.status === 'cooking' ? 'green' : 'primary'}" onClick=${() => move(order, STATUS[order.status].next, true)}>
        ${order.status === 'ready' && order.source === 'dinein' ? 'Served' : STATUS[order.status].action}
      <//>
    </footer>
  </article>`;
}

export function Kitchen({ me }) {
  const { data, error, reload } = useData('/orders?view=kitchen', 4000);
  const [sound, setSoundState] = useState(soundOn());
  const seen = useRef(null);
  const offset = useRef(0);
  useWakeLock();

  useEffect(() => {
    if (!data) return;
    offset.current = new Date(data.now).getTime() - Date.now();
    const fresh = data.orders.filter((o) => o.status === 'new').map((o) => o.id);
    if (seen.current && fresh.some((id) => !seen.current.has(id))) chime();
    seen.current = new Set([...(seen.current || []), ...fresh]);
  }, [data]);

  if (!data) return html`<${Loading} error=${error} retry=${reload} />`;

  const minutesSince = (iso) => Math.max(0, Math.floor((Date.now() + offset.current - new Date(iso).getTime()) / 60000));

  const move = async (order, status, undoable) => {
    const send = (to, from) => api(`/orders/${order.id}/status`, { method: 'PATCH', body: { status: to, from } });
    const ok = await attempt(() => send(status, order.status));
    await reload();
    if (ok && undoable) {
      toast(`#${order.number} → ${STATUS[status].name}`, {
        action: 'Undo',
        onAction: async () => {
          await attempt(() => send(order.status, status));
          await reload();
        },
      });
    }
  };

  return html`
    <div class="title-row">
      <h1>Kitchen</h1>
      <button
        type="button"
        class="btn"
        aria-pressed=${sound}
        onClick=${() => {
          setSound(!sound);
          setSoundState(!sound);
          if (!sound) setTimeout(chime, 100);
        }}
      >${sound ? '🔔 Sound on' : '🔕 Sound off'}</button>
    </div>
    ${error && html`<p class="banner" role="alert">📡 ${error.message} Showing the last update.</p>`}
    <div class="board">
      ${['new', 'cooking', 'ready'].map((status) => {
        const list = data.orders.filter((o) => o.status === status);
        return html`<section key=${status} class="lane ${status}">
          <h2>${STATUS[status].icon} ${STATUS[status].name} <span>${list.length}</span></h2>
          ${list.map(
            (o) => html`<${Ticket} key=${o.id} order=${o} move=${move} settings=${me.settings} minutes=${minutesSince(o.queuedAt || o.createdAt)} />`
          )}
          ${!list.length && html`<p class="muted lane-empty">Nothing here</p>`}
        </section>`;
      })}
    </div>
  `;
}
