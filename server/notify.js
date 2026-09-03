// Email is sent via Zoho ZeptoMail's HTTP API (not SMTP) because Render blocks
// outbound SMTP ports on all its web service plans (common anti-spam measure
// across most PaaS providers). ZeptoMail sends over HTTPS, so it isn't affected.
// Docs: https://www.zoho.com/zeptomail/help/api/email-sending.html

const ZEPTOMAIL_API_URL = 'https://api.zeptomail.in/v1.1/email'; // use .com instead of .in if your ZeptoMail account is on the .com data center

async function sendViaZeptoMail({ to, toName, subject, html, replyTo }) {
  const token = process.env.ZEPTOMAIL_TOKEN;
  const fromEmail = process.env.ZEPTOMAIL_FROM_EMAIL;
  const fromName = process.env.ZEPTOMAIL_FROM_NAME || 'NBC Helpdesk';

  if (!token || !fromEmail) {
    console.warn('[notify] ZeptoMail not configured — skipping email. Set ZEPTOMAIL_TOKEN and ZEPTOMAIL_FROM_EMAIL.');
    return;
  }

  const body = {
    from: { address: fromEmail, name: fromName },
    to: [{ email_address: { address: to, name: toName || to } }],
    subject,
    htmlbody: html,
  };
  if (replyTo) {
    body.reply_to = [{ address: replyTo }];
  }

  const res = await fetch(ZEPTOMAIL_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: token, // ZeptoMail token already includes the "Zoho-enczapikey " prefix
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`ZeptoMail send failed (${res.status}): ${text}`);
  }
}

async function sendTicketEmail(ticket, app) {
  const to = process.env.HELPDESK_INBOX_EMAIL;
  if (!to) {
    console.warn('[notify] HELPDESK_INBOX_EMAIL not set — skipping email.');
    return;
  }
  const subject = `[${ticket.category}] ${app.name} — ${ticket.id}`;
  const html = `
    <h2>New Helpdesk Ticket ${ticket.id}</h2>
    <p><b>App:</b> ${app.name} (${app.client_name || 'n/a'})</p>
    <p><b>Category:</b> ${ticket.category}</p>
    <p><b>Message:</b></p>
    <blockquote>${escapeHtml(ticket.message).replace(/\n/g, '<br/>')}</blockquote>
    <p><b>Contact:</b> ${ticket.contact_name || 'n/a'} (${ticket.contact_email || 'n/a'})</p>
    <p><b>Page:</b> ${ticket.page_url || 'n/a'}</p>
    <p><b>App version:</b> ${ticket.app_version || 'n/a'}</p>
    <p><b>Device/browser:</b> ${ticket.device_info || 'n/a'}</p>
    <p><b>Received:</b> ${ticket.created_at}</p>
  `;
  await sendViaZeptoMail({
    to,
    subject,
    html,
    replyTo: ticket.contact_email || undefined,
  });
}

async function sendConfirmationEmail(ticket, app) {
  if (!ticket.contact_email) return;
  await sendViaZeptoMail({
    to: ticket.contact_email,
    toName: ticket.contact_name,
    subject: `We received your request — ${ticket.id}`,
    html: `<p>Hi ${ticket.contact_name || ''},</p>
      <p>Thanks for reaching out about <b>${app.name}</b>. We've logged your request as ticket <b>${ticket.id}</b> and our team will respond within 24 hours.</p>
      <p><b>Your message:</b><br/>${escapeHtml(ticket.message)}</p>
      <p>— Nishan Business Consultants Helpdesk</p>`,
  });
}

async function notifySlack(ticket, app) {
  const url = process.env.SLACK_WEBHOOK_URL;
  if (!url) return;
  const text =
    `*New Ticket ${ticket.id}* (${ticket.category})\n` +
    `App: *${app.name}* (${app.client_name || 'n/a'})\n` +
    `From: ${ticket.contact_name || 'n/a'} <${ticket.contact_email || 'n/a'}>\n` +
    `Page: ${ticket.page_url || 'n/a'}\n` +
    `> ${ticket.message}`;
  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  }).catch((err) => console.error('[notify] Slack webhook failed:', err.message));
}

function escapeHtml(str = '') {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

module.exports = { sendTicketEmail, sendConfirmationEmail, notifySlack };
