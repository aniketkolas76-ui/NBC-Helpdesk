// Money sums for bills, in paise, and the invoice numbering.

const total = (list) => list.reduce((a, b) => a + b, 0);

// Splits `amount` in proportion to `weights` without losing or inventing a paisa.
function share(amount, weights) {
  const sum = total(weights);
  if (!sum) return weights.map(() => 0);
  const exact = weights.map((w) => (amount * w) / sum);
  const out = exact.map(Math.floor);
  const order = exact.map((v, i) => [v - out[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0, left = amount - total(out); left > 0; k += 1, left -= 1) out[order[k % order.length][1]] += 1;
  return out;
}

const gross = (line) => Math.round(line.price * line.qty);

// A percent (0-100) or a flat amount in paise, never more than the bill itself.
function discountAmount(sum, type, value) {
  const wanted = type === 'percent' ? Math.round((sum * value) / 100) : Math.round(value);
  return Math.max(0, Math.min(sum, wanted));
}

// lines: [{ price, qty, gstRate, taxIncl }]. The discount comes off before GST.
function priceLines(lines, { discountType = 'amount', discountValue = 0 } = {}) {
  const amounts = lines.map(gross);
  const subtotal = total(amounts);
  const discount = discountAmount(subtotal, discountType, discountValue);
  const cuts = share(discount, amounts);
  const priced = lines.map((line, i) => {
    const net = amounts[i] - cuts[i];
    let tax = 0;
    if (line.gstRate > 0) {
      tax = line.taxIncl
        ? net - Math.round((net * 100) / (100 + line.gstRate))
        : Math.round((net * line.gstRate) / 100);
    }
    return { disc: cuts[i], tax, total: line.taxIncl ? net : net + tax };
  });
  return { lines: priced, subtotal, discount, tax: total(priced.map((l) => l.tax)), total: total(priced.map((l) => l.total)) };
}

// Restaurant bills are rounded to the nearest rupee.
const roundOff = (paise) => Math.round(paise / 100) * 100 - paise;

// GST split by rate, for the bill and the reports.
function taxByRate(lines) {
  const rates = new Map();
  for (const line of lines) {
    if (!(line.tax > 0)) continue;
    const row = rates.get(line.gstRate) || { rate: line.gstRate, taxable: 0, tax: 0 };
    row.taxable += line.total - line.tax;
    row.tax += line.tax;
    rates.set(line.gstRate, row);
  }
  return [...rates.values()].sort((a, b) => a.rate - b.rate);
}

// The Indian financial year runs April to March: 2026-04-01 starts "26-27".
function financialYear(day) {
  const year = Number(day.slice(0, 4));
  const start = Number(day.slice(5, 7)) >= 4 ? year : year - 1;
  const two = (n) => String(n % 100).padStart(2, '0');
  return `${two(start)}-${two(start + 1)}`;
}

// Invoices are "26-27/000001"; credit notes pass prefix "CN". Call inside a transaction,
// so a failed sale does not leave a gap in the numbers.
async function nextNumber(q, day, prefix = '') {
  const series = `${prefix}${financialYear(day)}`;
  const [{ n }] = await q(
    `INSERT INTO invoice_counters (series, n) VALUES ($1, 1)
     ON CONFLICT (series) DO UPDATE SET n = invoice_counters.n + 1 RETURNING n`,
    [series]
  );
  return `${series}/${String(n).padStart(6, '0')}`;
}

module.exports = { share, priceLines, roundOff, taxByRate, financialYear, nextNumber };
