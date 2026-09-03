const nodemailer = require('nodemailer');

const transporter = process.env.SMTP_HOST
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 587),
      secure: process.env.SMTP_SECURE === 'true',
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
        : undefined,
    })
  : null;

async function sendTicketEmail(ticket, app) {
  if (!transporter) {
    console.warn('[notify] SMTP not configured — skipping email. See .env.example');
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
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: process.env.HELPDESK_INBOX_EMAIL,
    replyTo: ticket.contact_email || undefined,
    subject,
    html,
  });
}

async function sendConfirmationEmail(ticket, app) {
  if (!transporter || !ticket.contact_email) return;
  await transporter.sendMail({
    from: process.env.SMTP_FROM || process.env.SMTP_USER,
    to: ticket.contact_email,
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
