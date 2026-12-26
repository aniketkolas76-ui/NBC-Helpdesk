-- Money is stored in paise (integers). "day" is the business date in the kitchen's time zone.

CREATE TABLE IF NOT EXISTS settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  data JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','counter','kitchen')),
  pin_salt TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS brands (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  emoji TEXT NOT NULL DEFAULT '🍽️',
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS dishes (
  id SERIAL PRIMARY KEY,
  brand_id INT NOT NULL REFERENCES brands(id),
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Main',
  price INT NOT NULL CHECK (price >= 0),
  diet TEXT NOT NULL DEFAULT 'veg' CHECK (diet IN ('veg','nonveg','egg')),
  emoji TEXT NOT NULL DEFAULT '🍛',
  available BOOLEAN NOT NULL DEFAULT TRUE,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS suppliers (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS items (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  unit TEXT NOT NULL,
  qty NUMERIC(14,4) NOT NULL DEFAULT 0,
  min_qty NUMERIC(14,4) NOT NULL DEFAULT 0,
  cost NUMERIC(14,4) NOT NULL DEFAULT 0,          -- paise per unit, weighted average
  expiry DATE,                                    -- earliest expiry of what is on the shelf
  supplier_id INT REFERENCES suppliers(id) ON DELETE SET NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS recipes (
  dish_id INT NOT NULL REFERENCES dishes(id) ON DELETE CASCADE,
  item_id INT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  qty NUMERIC(14,4) NOT NULL CHECK (qty > 0),     -- per plate, in the item's unit
  PRIMARY KEY (dish_id, item_id)
);

CREATE TABLE IF NOT EXISTS customers (
  phone TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS day_counters (
  day DATE PRIMARY KEY,
  n INT NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  id SERIAL PRIMARY KEY,
  number INT NOT NULL,                            -- restarts at 1 each day
  day DATE NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','new','cooking','ready','done','cancelled')),
  customer_name TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  customer_address TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  subtotal INT NOT NULL,
  tax INT NOT NULL,
  total INT NOT NULL,
  commission INT NOT NULL DEFAULT 0,
  payment TEXT CHECK (payment IN ('cash','upi','card','app')),
  paid_at TIMESTAMPTZ,
  paid_day DATE,
  stock_used BOOLEAN NOT NULL DEFAULT FALSE,
  track_token TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  queued_at TIMESTAMPTZ                           -- when the kitchen got it; timers start here
);
CREATE INDEX IF NOT EXISTS orders_day ON orders(day);
CREATE INDEX IF NOT EXISTS orders_status ON orders(status);
CREATE INDEX IF NOT EXISTS orders_phone ON orders(customer_phone);

CREATE TABLE IF NOT EXISTS order_lines (
  id SERIAL PRIMARY KEY,
  order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id INT NOT NULL REFERENCES dishes(id),
  name TEXT NOT NULL,
  price INT NOT NULL,
  qty INT NOT NULL CHECK (qty > 0),
  cost INT NOT NULL DEFAULT 0                     -- ingredient cost per plate when ordered
);
CREATE INDEX IF NOT EXISTS order_lines_order ON order_lines(order_id);

CREATE TABLE IF NOT EXISTS stock_moves (
  id SERIAL PRIMARY KEY,
  item_id INT NOT NULL REFERENCES items(id),
  kind TEXT NOT NULL CHECK (kind IN ('open','buy','use','waste','count')),
  qty NUMERIC(14,4) NOT NULL,                     -- signed change
  value INT NOT NULL DEFAULT 0,
  from_cash BOOLEAN NOT NULL DEFAULT FALSE,
  supplier_id INT REFERENCES suppliers(id) ON DELETE SET NULL,
  order_id INT REFERENCES orders(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  day DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_moves_item ON stock_moves(item_id);
CREATE INDEX IF NOT EXISTS stock_moves_day ON stock_moves(day);
CREATE INDEX IF NOT EXISTS stock_moves_order ON stock_moves(order_id);

CREATE TABLE IF NOT EXISTS expenses (
  id SERIAL PRIMARY KEY,
  day DATE NOT NULL,
  category TEXT NOT NULL,
  amount INT NOT NULL CHECK (amount > 0),
  from_cash BOOLEAN NOT NULL DEFAULT TRUE,
  note TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS expenses_day ON expenses(day);

CREATE TABLE IF NOT EXISTS day_closes (
  day DATE PRIMARY KEY,
  opening INT NOT NULL,
  cash_sales INT NOT NULL,
  cash_out INT NOT NULL,
  expected INT NOT NULL,
  counted INT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  closed_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
