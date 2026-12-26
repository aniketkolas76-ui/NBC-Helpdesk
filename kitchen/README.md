# Kitchen — cloud kitchen, restaurant and shop management

A simple web app for a delivery kitchen with an attached restaurant and retail counter: orders, table
billing, kitchen screen, stock, menu, party orders and money. One kitchen and one stock room serve all of it.
It works on a phone, tablet or laptop and can be added to the home screen.

It is separate from the helpdesk in the rest of this repository and shares no code with it.

## Try it in two minutes

Needs Node 20.12 to 24.

```bash
cd kitchen
npm install
npm run demo
```

Open http://localhost:4100 and tap **Owner**, **Counter**, **Kitchen**, **Cashier** or **Waiter**
(PINs 111111, 222222, 333333, 444444, 555555). The demo has sample data and forgets everything when stopped.

## What you can do

| Screen | What it does |
|---|---|
| **Home** | Today's sales and orders, and what needs attention: new online orders, late orders, unpaid bills, low and expiring stock, coming party orders |
| **Billing** | Restaurant POS: tables, counter and takeaway sales, a kitchen ticket per round, discounts, cash, UPI, card or split payment, GST invoices, returns |
| **Orders** | Tap dishes to take an order (walk-in, phone, WhatsApp, Swiggy, Zomato), take payment, print or WhatsApp the bill |
| **Kitchen** | Big tickets: New → Cooking → Ready → Handed over, with undo, timers and a chime |
| **Stock** | Quantities, low and expiry warnings, purchases, wastage, counts, a "To buy" list for each supplier |
| **More → Menu** | Dishes, prices, a separate restaurant price, recipes, profit per plate, sold-out switches, several brands |
| **More → Shop products** | Packaged goods with barcode, MRP, GST %, HSN, sold by piece or weight |
| **More → Party orders** | Quote, advance, ingredients needed and short, send to kitchen, balance |
| **More → Money** | Reports, expenses, end-of-day cash count, Excel (CSV) export |
| **More → Team** | A PIN per person: Owner, Counter, Kitchen, Cashier or Waiter |
| **More → Order link** | A link and QR code where customers order from you directly |

| Role | Can use |
|---|---|
| Owner | Everything |
| Counter | Delivery orders, payments, kitchen, stock, party orders, expenses, day close, order link |
| Kitchen | Kitchen screen, sold-out switches, stock levels and wastage. No bills, sales figures or customer details |
| Cashier | Restaurant billing, payments, returns, tables, party orders, shop stock, expenses, day close |
| Waiter | Tables: take orders, send them to the kitchen, show the bill. No payments or discounts |

## Restaurant and shop

- **One kitchen screen.** Table, takeaway, delivery and party food all arrive there.
- **One stock.** Recipe ingredients come off when cooking starts, whichever counter sold the dish. Shop
  goods come off as soon as they are billed. **Money → Reports** shows where each item went.
- **Packing material.** Mark boxes and bags as such in **Stock**. They are not used up by food served at a table.
- **Food taken off a bill** after cooking started is counted as waste, and listed in the reports.
- **Barcodes:** a USB or Bluetooth scanner works like a keyboard. The camera button appears in browsers that
  can read barcodes, such as Chrome on Android.
- **Printing:** bills print from the browser to an 80 mm or 58 mm receipt printer set up on that device, or
  go out on WhatsApp.
- **Invoices** are numbered through each financial year (April to March); returns get credit note numbers.
  Download them from **Money → Reports** for your accountant.
- **Start-up:** add your tables under **Billing → Edit tables**, shop goods under **More → Shop products**,
  and restaurant-only dishes as their own brand under **More → Menu**.

## Use it for real

Real use needs a place to keep data and an owner PIN. There are no default PINs.

### Option A: in the cloud (Neon + Render)

1. Create a Postgres database (for example a project on [Neon](https://neon.tech)) and copy its connection string.
2. On Render, create a **Web Service** from this repository with:
   - Root Directory: `kitchen`
   - Region: the one nearest your database (Singapore for India)
   - Build command: `npm ci`
   - Start command: `npm start`
   - Health check path: `/health`
3. Add these environment variables:
   - `DATABASE_URL` — the connection string
   - `OWNER_PIN` — 6 digits only you know (needed for the first start only)
4. Open the service address and sign in with your PIN.

Each open screen refreshes every few seconds, so the database stays awake while the kitchen is
open. Check that your database plan's monthly allowance covers your opening hours.
Free web plans also sleep when nobody is using them, so the first visit of the day is slow.

### Option B: one computer in the kitchen

Data stays in a folder on that computer, and tablets connect over the same Wi-Fi.

```bash
cd kitchen
npm install
cp .env.example .env     # set DB_DIR=./data/db and OWNER_PIN
npm start
```

Other devices open `http://<that computer's IP address>:4100`. **Back up the `data` folder.**
Customers outside your Wi-Fi cannot use the order link this way.

### Look around with sample data first

Add `SAMPLE_DATA=1` next to `OWNER_PIN` before the first start. The empty database is filled with
the sample kitchen, and only your PIN signs in (there are no public demo PINs). Changing it later
has no effect.

To start for real, create a new database, point `DATABASE_URL` at it and remove `SAMPLE_DATA`.

Do not use `npm run demo` on a small free web plan: its built-in database needs about 750 MB of memory.

### Updating an existing install

Deploy the new code and restart (on Render: **Manual Deploy → Deploy latest commit**). The database upgrades
itself on start and keeps its records. Take a backup or a database branch first. An install that was started
with `SAMPLE_DATA=1` and still has the sample UPI ID also gets sample tables, products, bills and parties.

### First things to set up

Home shows this checklist until you add a dish:

1. **Settings:** business name, address, GSTIN, FSSAI, UPI ID, GST %, app commissions.
2. **Menu:** your brands and dishes.
3. **Stock:** what is in the store room, then a recipe for each dish.
4. **Team:** PINs for your staff.

### Forgot the owner PIN?

Set `RESET_OWNER_PIN` to a new 6-digit number, restart, sign in, then remove the variable.

## Good to know

- **Swiggy and Zomato orders are typed in by hand.** Automatic sync needs partner access from them.
- **UPI payments are not confirmed automatically.** Check your UPI app before marking an order paid.
- **GST:** by default no GST is added to Swiggy and Zomato orders, because those apps usually collect it.
  Confirm your set-up with your accountant.
- **Online orders wait** until someone taps Accept. The link is off until you turn it on.
- **Expiry** is one date per item (the earliest on the shelf), not per batch.
- **Billing needs the internet** (or your Wi-Fi, for a kitchen computer). There is no offline mode.
- **Not included:** customer credit accounts, loyalty points, and an automatic service charge.
- **GST on bills:** shop MRPs include GST. Food follows your GST % setting. Table bills and parties are
  rounded to the nearest rupee. Ask your accountant to check the rates and the invoice format.
- **One business, one GSTIN, one cash drawer.**
- **Profit is an estimate:** sales without GST, minus commission, recipe ingredients, logged wastage and
  expenses. Dishes without a recipe count as costing nothing. Count corrections are not included.
- **PIN safety:** 5 wrong PINs pause that device for 5 minutes. 30 wrong PINs from anywhere pause new
  sign-ins for 15 minutes; people already signed in carry on.
- One kitchen, English, rupees, Indian time.

## Tests

```bash
npm test
# or against a real Postgres whose name contains "test" (it is wiped):
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/kitchen_test npm test
```

## Code map

```
server/   Express API. orders.js holds kitchen orders and stock rules, bills.js the restaurant bills,
          pricing.js the arithmetic; schema.sql and migrations/ the tables
public/   The screens (Preact, no build step). order.html is the customer page
test/     End-to-end API tests
```
