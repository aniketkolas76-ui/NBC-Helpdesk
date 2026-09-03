# NBC Helpdesk — 24hr Client Feedback System

Central helpdesk so every client app can send feedback/support requests (bug fixes, change
requests, upgrades, new service subscriptions) straight to your team, tagged with exactly which
app and page they came from.

## Structure

- `server/` — Node/Express API. Receives tickets, stores them in SQLite, emails
  `HELPDESK_INBOX_EMAIL` via Zoho ZeptoMail's HTTP API, optionally posts to Slack/Teams, sends
  the client a confirmation email.
  (Email goes through ZeptoMail's HTTPS API rather than SMTP because most PaaS hosts, including
  Render, block outbound SMTP ports as an anti-spam measure.)
- `widget/widget.js` — embeddable feedback button + form for **web** client apps (one `<script>` tag).
- `widget/mobile-webview.html` — same form as a standalone page for **mobile app WebViews**.
- `dashboard/index.html` — simple admin page to view/triage tickets (login with the admin token).

## 1. Run the server

```bash
cd server
npm install
cp .env.example .env
# edit .env: ZeptoMail token/from-email, HELPDESK_INBOX_EMAIL, ADMIN_TOKEN, optional SLACK_WEBHOOK_URL
npm start
```

Server runs on `http://localhost:4000` by default. Deploy it anywhere that runs Node
(Render, Railway, a VPS, etc.) and give it a stable URL, e.g. `https://helpdesk.nishanbc.com`.

## 2. Register each client app

Each app you've given to a client gets its own `app_id` + `api_key` so tickets are tagged
correctly. Register one with the admin API:

```bash
curl -X POST https://helpdesk.nishanbc.com/api/admin/apps \
  -H "Content-Type: application/json" \
  -H "x-admin-token: YOUR_ADMIN_TOKEN" \
  -d '{"id":"acme-crm","name":"Acme CRM","client_name":"Acme Pvt Ltd"}'
```

Response includes an `api_key` — save it, you'll put it into that app's widget snippet.

## 3. Add the widget to a web client app

Add this before `</body>` in the app (any framework — plain HTML, React, Angular, etc.):

```html
<script
  src="https://helpdesk.nishanbc.com/widget.js"
  data-app-id="acme-crm"
  data-api-key="THE_API_KEY_FROM_STEP_2"
  data-api-base="https://helpdesk.nishanbc.com"
  data-user-name="{{logged in user's name, optional}}"
  data-user-email="{{logged in user's email, optional}}">
</script>
```

That's it — a floating "💬 Feedback" button appears on every page.
(`widget.js` currently lives in `widget/` — host it as a static file from the server, a CDN, or S3.)

## 4. Add it to a mobile app

Open `widget/mobile-webview.html` inside a WebView, passing config via the query string:

```
https://helpdesk.nishanbc.com/mobile-webview.html
  ?app_id=acme-mobile
  &api_key=THE_API_KEY
  &api_base=https://helpdesk.nishanbc.com
  &app_version=1.4.2
  &user_name=John
  &user_email=john%40acme.com
```

Trigger it from a "Feedback" button/menu item already in the app's native UI.

## 5. Triage tickets

Open `dashboard/index.html` (host it as a static page), sign in with your `API Base URL` +
`ADMIN_TOKEN`, and track status per ticket (Open → In Progress → Resolved).

Every ticket also lands in `HELPDESK_INBOX_EMAIL` immediately with full context (app, page,
category, message, contact info, device info) — so email alone is enough to run this day one,
before you even open the dashboard.

## Security notes before going live

- Set `ALLOWED_ORIGINS` in `.env` to the real domains of your client apps instead of `*`.
- Treat `ADMIN_TOKEN` like a password — only your team should have it.
- The widget's `api_key` is per-app but is visible in client-side code (like any public widget
  key) — it only allows creating tickets for that one `app_id`, nothing else, so this is fine by
  design (same model as e.g. Intercom/Stripe publishable keys).
- Consider rate-limiting `/api/tickets` (e.g. via a reverse proxy) to prevent spam.

## Roadmap / phase 2+ ideas

- SLA auto-escalation if a ticket sits "Open" past 24h (cron + Slack ping)
- Attachments (screenshots) on tickets
- Per-client ticket history/analytics
- Two-way email replies threaded back into the ticket
