-- Restaurant billing, packaged goods and party orders, on top of schema.sql.
-- Runs once. It only adds to the existing tables, so earlier records stay as they are.

ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('owner','counter','kitchen','cashier','waiter'));

ALTER TABLE brands ADD COLUMN in_restaurant BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE brands ADD COLUMN in_delivery BOOLEAN NOT NULL DEFAULT TRUE;

-- A packaged good is a "dish" without a brand that sells one unit of one stock item.
ALTER TABLE dishes ALTER COLUMN brand_id DROP NOT NULL;
ALTER TABLE dishes ADD COLUMN kind TEXT NOT NULL DEFAULT 'food' CHECK (kind IN ('food','packaged'));
ALTER TABLE dishes ADD COLUMN outlet_price INT CHECK (outlet_price >= 0);    -- restaurant price, if different
ALTER TABLE dishes ADD COLUMN barcode TEXT NOT NULL DEFAULT '';
ALTER TABLE dishes ADD COLUMN hsn TEXT NOT NULL DEFAULT '';
ALTER TABLE dishes ADD COLUMN gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0;      -- packaged goods; MRP includes it
ALTER TABLE dishes ADD COLUMN unit TEXT NOT NULL DEFAULT 'pcs' CHECK (unit IN ('pcs','kg'));
ALTER TABLE dishes ADD COLUMN item_id INT REFERENCES items(id);
CREATE UNIQUE INDEX dishes_barcode ON dishes(barcode) WHERE barcode <> '' AND active;

ALTER TABLE items ADD COLUMN retail BOOLEAN NOT NULL DEFAULT FALSE;
-- Boxes, bags and the like go out with delivery and takeaway, not with food served at a table.
ALTER TABLE items ADD COLUMN packing BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE items SET packing = TRUE WHERE name = 'Delivery boxes' AND unit = 'pcs';

CREATE TABLE dining_tables (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  area TEXT NOT NULL DEFAULT '',
  seats INT NOT NULL DEFAULT 4,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

-- One bill per table visit or counter sale. Its orders are the kitchen tickets.
CREATE TABLE bills (
  id SERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('dinein','takeaway')),
  table_id INT REFERENCES dining_tables(id),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','paid','void')),
  day DATE NOT NULL,
  guests INT NOT NULL DEFAULT 0,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  discount_type TEXT NOT NULL DEFAULT 'amount' CHECK (discount_type IN ('amount','percent')),
  discount_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  subtotal INT NOT NULL DEFAULT 0,
  discount INT NOT NULL DEFAULT 0,
  tax INT NOT NULL DEFAULT 0,
  round_off INT NOT NULL DEFAULT 0,
  total INT NOT NULL DEFAULT 0,
  invoice_no TEXT UNIQUE,
  paid_day DATE,
  paid_at TIMESTAMPTZ,
  opened_by TEXT NOT NULL DEFAULT '',
  settled_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX bills_open_table ON bills(table_id) WHERE status = 'open' AND table_id IS NOT NULL;
CREATE INDEX bills_status ON bills(status);
CREATE INDEX bills_paid_day ON bills(paid_day);

CREATE TABLE party_orders (
  id SERIAL PRIMARY KEY,
  event_date DATE NOT NULL,
  event_time TEXT NOT NULL DEFAULT '',
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  guests INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'quote' CHECK (status IN ('quote','confirmed','cancelled')),
  subtotal INT NOT NULL,
  discount INT NOT NULL DEFAULT 0,
  tax INT NOT NULL,
  round_off INT NOT NULL DEFAULT 0,
  total INT NOT NULL,
  invoice_no TEXT UNIQUE,
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX party_orders_date ON party_orders(event_date);

CREATE TABLE party_lines (
  id SERIAL PRIMARY KEY,
  party_id INT NOT NULL REFERENCES party_orders(id) ON DELETE CASCADE,
  dish_id INT NOT NULL REFERENCES dishes(id),
  name TEXT NOT NULL,
  price INT NOT NULL,
  qty INT NOT NULL CHECK (qty > 0)
);
CREATE INDEX party_lines_party ON party_lines(party_id);

ALTER TABLE orders ADD COLUMN bill_id INT REFERENCES bills(id);
ALTER TABLE orders ADD COLUMN party_id INT REFERENCES party_orders(id);
ALTER TABLE orders ADD COLUMN table_name TEXT NOT NULL DEFAULT '';
ALTER TABLE orders ADD COLUMN invoice_no TEXT;
CREATE INDEX orders_bill ON orders(bill_id);
CREATE INDEX orders_party ON orders(party_id);

ALTER TABLE order_lines ALTER COLUMN qty TYPE NUMERIC(10,3);                 -- goods sold by weight
ALTER TABLE order_lines ADD COLUMN kind TEXT NOT NULL DEFAULT 'food';
ALTER TABLE order_lines ADD COLUMN unit TEXT NOT NULL DEFAULT 'pcs';
ALTER TABLE order_lines ADD COLUMN hsn TEXT NOT NULL DEFAULT '';
ALTER TABLE order_lines ADD COLUMN gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE order_lines ADD COLUMN tax_incl BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE order_lines ADD COLUMN disc INT NOT NULL DEFAULT 0;
ALTER TABLE order_lines ADD COLUMN tax INT NOT NULL DEFAULT 0;
ALTER TABLE order_lines ADD COLUMN total INT NOT NULL DEFAULT 0;

-- Give earlier sales the same per-line GST details that new ones carry.
UPDATE order_lines l SET
  gst_rate = COALESCE(ROUND(100.0 * o.tax / NULLIF(o.total - o.tax, 0), 1), 0),
  tax = COALESCE(ROUND(o.tax * (l.price * l.qty) / NULLIF(o.subtotal, 0)), 0),
  total = COALESCE(ROUND(o.total * (l.price * l.qty) / NULLIF(o.subtotal, 0)), 0),
  tax_incl = (o.tax > 0 AND o.total = o.subtotal)
FROM orders o WHERE o.id = l.order_id;

-- Money received for table bills, counter sales and parties. Refunds are negative.
CREATE TABLE payments (
  id SERIAL PRIMARY KEY,
  bill_id INT REFERENCES bills(id),
  party_id INT REFERENCES party_orders(id),
  method TEXT NOT NULL CHECK (method IN ('cash','upi','card')),
  amount INT NOT NULL CHECK (amount <> 0),
  day DATE NOT NULL,
  taken_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX payments_day ON payments(day);
CREATE INDEX payments_bill ON payments(bill_id);
CREATE INDEX payments_party ON payments(party_id);

CREATE TABLE refunds (
  id SERIAL PRIMARY KEY,
  bill_id INT NOT NULL REFERENCES bills(id),
  credit_no TEXT NOT NULL UNIQUE,
  day DATE NOT NULL,
  amount INT NOT NULL,
  tax INT NOT NULL,
  method TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  made_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX refunds_day ON refunds(day);

CREATE TABLE refund_lines (
  id SERIAL PRIMARY KEY,
  refund_id INT NOT NULL REFERENCES refunds(id) ON DELETE CASCADE,
  line_id INT NOT NULL REFERENCES order_lines(id),
  qty NUMERIC(10,3) NOT NULL,
  amount INT NOT NULL,
  tax INT NOT NULL,
  restocked BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX refund_lines_line ON refund_lines(line_id);

-- Items taken off an open bill, so the owner can see what was removed and by whom.
CREATE TABLE cancelled_items (
  id SERIAL PRIMARY KEY,
  bill_id INT NOT NULL REFERENCES bills(id),
  day DATE NOT NULL,
  name TEXT NOT NULL,
  qty NUMERIC(10,3) NOT NULL,
  amount INT NOT NULL,
  cooked BOOLEAN NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX cancelled_items_day ON cancelled_items(day);

-- Invoice and credit note numbers run in order through each financial year.
CREATE TABLE invoice_counters (
  series TEXT PRIMARY KEY,
  n INT NOT NULL
);

ALTER TABLE stock_moves DROP CONSTRAINT stock_moves_kind_check;
ALTER TABLE stock_moves ADD CONSTRAINT stock_moves_kind_check
  CHECK (kind IN ('open','buy','use','waste','count','return'));
