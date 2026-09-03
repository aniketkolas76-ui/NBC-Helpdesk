/**
 * NBC Helpdesk Feedback Widget
 * Drop this into any client app:
 *
 *   <script
 *     src="https://helpdesk.nishanbc.com/widget.js"
 *     data-app-id="acme-crm"
 *     data-api-key="PUBLIC_WIDGET_KEY"
 *     data-api-base="https://helpdesk.nishanbc.com"
 *     data-user-name="John Doe"        (optional, if app knows the logged-in user)
 *     data-user-email="john@acme.com"  (optional)
 *   ></script>
 *
 * No framework dependency — plain JS + inline styles, safe to embed anywhere.
 */
(function () {
  var scriptTag = document.currentScript;
  var APP_ID = scriptTag.getAttribute('data-app-id');
  var API_KEY = scriptTag.getAttribute('data-api-key');
  var API_BASE = scriptTag.getAttribute('data-api-base') || '';
  var USER_NAME = scriptTag.getAttribute('data-user-name') || '';
  var USER_EMAIL = scriptTag.getAttribute('data-user-email') || '';

  if (!APP_ID || !API_KEY || !API_BASE) {
    console.error('[NBC Helpdesk Widget] Missing data-app-id / data-api-key / data-api-base on script tag.');
    return;
  }

  var css =
    '#nbc-hd-btn{position:fixed;bottom:20px;right:20px;z-index:999999;background:#2563eb;color:#fff;' +
    'border:none;border-radius:999px;padding:12px 18px;font:600 14px system-ui,sans-serif;cursor:pointer;' +
    'box-shadow:0 4px 14px rgba(0,0,0,.2);}' +
    '#nbc-hd-overlay{position:fixed;inset:0;background:rgba(0,0,0,.4);z-index:999998;display:none;' +
    'align-items:center;justify-content:center;}' +
    '#nbc-hd-modal{background:#fff;width:min(420px,92vw);border-radius:12px;padding:20px;font:14px system-ui,sans-serif;' +
    'color:#111;max-height:88vh;overflow:auto;}' +
    '#nbc-hd-modal h3{margin:0 0 12px;font-size:16px;}' +
    '#nbc-hd-modal label{display:block;margin:10px 0 4px;font-weight:600;font-size:12px;color:#333;}' +
    '#nbc-hd-modal select,#nbc-hd-modal textarea,#nbc-hd-modal input{width:100%;box-sizing:border-box;' +
    'padding:8px;border:1px solid #ccc;border-radius:6px;font:inherit;}' +
    '#nbc-hd-modal textarea{min-height:90px;resize:vertical;}' +
    '#nbc-hd-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:16px;}' +
    '#nbc-hd-actions button{padding:9px 16px;border-radius:6px;border:none;font:600 13px system-ui,sans-serif;cursor:pointer;}' +
    '#nbc-hd-cancel{background:#eee;color:#333;}' +
    '#nbc-hd-submit{background:#2563eb;color:#fff;}' +
    '#nbc-hd-msg{margin-top:10px;font-size:13px;}';

  var styleEl = document.createElement('style');
  styleEl.textContent = css;
  document.head.appendChild(styleEl);

  var btn = document.createElement('button');
  btn.id = 'nbc-hd-btn';
  btn.textContent = '💬 Feedback';
  document.body.appendChild(btn);

  var overlay = document.createElement('div');
  overlay.id = 'nbc-hd-overlay';
  overlay.innerHTML =
    '<div id="nbc-hd-modal">' +
    '<h3>Send feedback / request support</h3>' +
    '<label>What is this about?</label>' +
    '<select id="nbc-hd-category">' +
    '<option value="Bug/Update">Bug / needs a fix</option>' +
    '<option value="Change Request">Change to existing feature</option>' +
    '<option value="Upgrade">Upgrade request</option>' +
    '<option value="New Service">Subscribe to a new service</option>' +
    '<option value="Other">Other</option>' +
    '</select>' +
    '<label>Describe what you need</label>' +
    '<textarea id="nbc-hd-message" placeholder="Tell us as much detail as you can..."></textarea>' +
    '<label>Your name</label>' +
    '<input id="nbc-hd-name" type="text" value="' + escapeAttr(USER_NAME) + '" />' +
    '<label>Your email (so we can follow up)</label>' +
    '<input id="nbc-hd-email" type="email" value="' + escapeAttr(USER_EMAIL) + '" />' +
    '<div id="nbc-hd-msg"></div>' +
    '<div id="nbc-hd-actions">' +
    '<button id="nbc-hd-cancel">Cancel</button>' +
    '<button id="nbc-hd-submit">Send</button>' +
    '</div>' +
    '</div>';
  document.body.appendChild(overlay);

  function escapeAttr(s) {
    return String(s || '').replace(/"/g, '&quot;');
  }

  function open() { overlay.style.display = 'flex'; }
  function close() {
    overlay.style.display = 'none';
    document.getElementById('nbc-hd-msg').textContent = '';
  }

  btn.addEventListener('click', open);
  overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
  document.getElementById('nbc-hd-cancel').addEventListener('click', close);

  document.getElementById('nbc-hd-submit').addEventListener('click', function () {
    var category = document.getElementById('nbc-hd-category').value;
    var message = document.getElementById('nbc-hd-message').value.trim();
    var name = document.getElementById('nbc-hd-name').value.trim();
    var email = document.getElementById('nbc-hd-email').value.trim();
    var msgEl = document.getElementById('nbc-hd-msg');

    if (!message) {
      msgEl.style.color = '#b91c1c';
      msgEl.textContent = 'Please describe what you need.';
      return;
    }

    var submitBtn = document.getElementById('nbc-hd-submit');
    submitBtn.disabled = true;
    msgEl.style.color = '#333';
    msgEl.textContent = 'Sending...';

    fetch(API_BASE.replace(/\/$/, '') + '/api/tickets', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: APP_ID,
        api_key: API_KEY,
        category: category,
        message: message,
        contact_name: name,
        contact_email: email,
        page_url: window.location.href,
        app_version: (window.NBC_APP_VERSION || ''),
        device_info: navigator.userAgent,
      }),
    })
      .then(function (r) { return r.json().then(function (data) { return { ok: r.ok, data: data }; }); })
      .then(function (res) {
        submitBtn.disabled = false;
        if (res.ok) {
          msgEl.style.color = '#15803d';
          msgEl.textContent = 'Thanks! Ticket ' + res.data.ticket_id + ' created — we\'ll be in touch within 24 hours.';
          document.getElementById('nbc-hd-message').value = '';
          setTimeout(close, 2500);
        } else {
          msgEl.style.color = '#b91c1c';
          msgEl.textContent = res.data.error || 'Something went wrong. Please try again.';
        }
      })
      .catch(function () {
        submitBtn.disabled = false;
        msgEl.style.color = '#b91c1c';
        msgEl.textContent = 'Network error. Please try again.';
      });
  });
})();
