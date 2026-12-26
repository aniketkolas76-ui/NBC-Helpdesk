// Input validation, dates and CSV helpers.

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const bad = (message) => new HttpError(400, message);

function str(value, label, { max = 200, required = false } = {}) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw bad(`${label} must be text`);
  const out = value.trim();
  if (required && !out) throw bad(`${label} is required`);
  if (out.length > max) throw bad(`${label} is too long`);
  return out;
}

function num(value, label, { min = 0, max = 1e9, integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw bad(`${label} must be a number`);
  if (integer && !Number.isInteger(value)) throw bad(`${label} must be a whole number`);
  if (value < min || value > max) throw bad(`${label} is out of range`);
  return value;
}

const int = (value, label, opts = {}) => num(value, label, { ...opts, integer: true });

function oneOf(value, label, options) {
  if (!options.includes(value)) throw bad(`Choose a valid ${label}`);
  return value;
}

// Indian mobile numbers, stored as 10 digits. Empty is allowed unless required.
function phone(value, { required = false } = {}) {
  let digits = str(value, 'Phone', { max: 20 }).replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (!digits && !required) return '';
  if (digits.length !== 10) throw bad('Enter a 10-digit phone number');
  return digits;
}

function date(value, label = 'Date') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw bad(`${label} must be a date`);
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw bad(`${label} is not a real date`);
  }
  return value;
}

function todayIn(timezone, at = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(at);
}

function addDays(day, n) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Cells that start like a formula are prefixed so Excel shows them as text.
function csvCell(value) {
  let out = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(out)) out = `'${out}`;
  return /[",\r\n]/.test(out) ? `"${out.replace(/"/g, '""')}"` : out;
}

// Leading BOM so Excel reads the file as UTF-8.
const toCsv = (rows) => '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';

module.exports = { HttpError, bad, str, num, int, oneOf, phone, date, todayIn, addDays, toCsv };
