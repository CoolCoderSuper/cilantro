// The whole database. Money is in cents, dates are text like 2026-01-31.
export const SCHEMA = `
CREATE TABLE accounts(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('chequing','savings','credit','cash','investment','loan','asset')),
  institution TEXT,
  -- The bank's or brokerage's number for it, learned from an import.
  number TEXT UNIQUE,
  currency TEXT NOT NULL DEFAULT 'CAD',
  opening_balance INTEGER NOT NULL DEFAULT 0,
  opening_date TEXT NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE categories(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  parent_id INTEGER REFERENCES categories(id),
  kind TEXT NOT NULL CHECK(kind IN ('expense','income'))
);
CREATE TABLE merchants(
  id INTEGER PRIMARY KEY,
  key TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  never_bill INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE bills(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('bill','subscription','income')),
  merchant_id INTEGER REFERENCES merchants(id),
  account_id INTEGER REFERENCES accounts(id),
  amount INTEGER NOT NULL,
  cadence TEXT NOT NULL CHECK(cadence IN ('weekly','biweekly','semimonthly','monthly','quarterly','yearly')),
  next_due TEXT NOT NULL,
  anchor_day INTEGER NOT NULL,
  ended INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE transactions(
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  raw TEXT NOT NULL,
  payee TEXT NOT NULL,
  merchant_id INTEGER REFERENCES merchants(id),
  memo TEXT,
  external_id TEXT,
  reviewed INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  transfer_id INTEGER,
  bill_id INTEGER REFERENCES bills(id),
  suggested_category_id INTEGER REFERENCES categories(id),
  suggestion_confidence REAL,
  suggestion_reason TEXT
);
-- Includes amount so balances never have to read the table itself.
CREATE INDEX tx_account_date ON transactions(account_id, date, amount);
CREATE INDEX tx_date ON transactions(date, id);
CREATE INDEX tx_merchant ON transactions(merchant_id);
CREATE INDEX tx_amount ON transactions(amount, date);
CREATE INDEX tx_unreviewed ON transactions(merchant_id) WHERE reviewed = 0;
-- What you chose before for a merchant, newest first. Looked up for every imported row.
CREATE INDEX tx_memory ON transactions(merchant_id, date, id) WHERE reviewed = 1 AND source = 'you';
CREATE INDEX tx_transfer ON transactions(transfer_id) WHERE transfer_id IS NOT NULL;
CREATE INDEX tx_bill ON transactions(bill_id) WHERE bill_id IS NOT NULL;
CREATE UNIQUE INDEX tx_external ON transactions(account_id, external_id) WHERE external_id IS NOT NULL;
CREATE TABLE splits(
  id INTEGER PRIMARY KEY,
  transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  category_id INTEGER REFERENCES categories(id),
  to_account_id INTEGER REFERENCES accounts(id),
  memo TEXT,
  CHECK(category_id IS NULL OR to_account_id IS NULL)
);
CREATE INDEX split_tx ON splits(transaction_id);
CREATE INDEX split_category ON splits(category_id);
CREATE INDEX split_account ON splits(to_account_id) WHERE to_account_id IS NOT NULL;
CREATE TABLE rules(
  id INTEGER PRIMARY KEY,
  contains TEXT NOT NULL,
  account_id INTEGER REFERENCES accounts(id),
  amount_min INTEGER,
  amount_max INTEGER,
  category_id INTEGER REFERENCES categories(id),
  to_account_id INTEGER REFERENCES accounts(id),
  payee TEXT,
  priority INTEGER NOT NULL DEFAULT 100
);
-- What a statement or a holdings file said the account was worth.
CREATE TABLE valuations(
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  date TEXT NOT NULL,
  value INTEGER NOT NULL,
  UNIQUE(account_id, date)
);
-- How a custom investment grows. Each row takes over from the one before on its date.
CREATE TABLE formulas(
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  effective_from TEXT NOT NULL,
  mode TEXT NOT NULL CHECK(mode IN ('per_deposit','daily','monthly')),
  formula TEXT NOT NULL,
  params TEXT NOT NULL,
  UNIQUE(account_id, effective_from)
);
CREATE TABLE loans(
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL UNIQUE REFERENCES accounts(id),
  style TEXT NOT NULL CHECK(style IN ('amortizing','revolving')),
  compounding TEXT NOT NULL CHECK(compounding IN ('annual','semiannual','monthly','daily')),
  frequency TEXT NOT NULL CHECK(frequency IN ('weekly','biweekly','semimonthly','monthly')),
  first_payment TEXT NOT NULL,
  interest_category_id INTEGER REFERENCES categories(id)
);
CREATE TABLE loan_terms(
  id INTEGER PRIMARY KEY,
  loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  effective_from TEXT NOT NULL,
  rate_percent REAL NOT NULL,
  payment INTEGER NOT NULL,
  UNIQUE(loan_id, effective_from)
);
CREATE TABLE fx_rates(
  id INTEGER PRIMARY KEY,
  currency TEXT NOT NULL UNIQUE,
  cad REAL NOT NULL
);
CREATE TABLE saved_reports(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT,
  chart TEXT NOT NULL CHECK(chart IN ('table','bar','line')),
  -- Either SQL, or JSON for a report made without it.
  sql TEXT,
  spec TEXT,
  CHECK((sql IS NULL) <> (spec IS NULL))
);
-- What's on the dashboard: a standard report's key, or one you saved.
CREATE TABLE dashboard(
  id INTEGER PRIMARY KEY,
  standard TEXT UNIQUE,
  report_id INTEGER UNIQUE REFERENCES saved_reports(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  CHECK((standard IS NULL) <> (report_id IS NULL))
);
-- Everything in the account on one day. Each import keeps its own day.
CREATE TABLE holdings(
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  date TEXT NOT NULL,
  symbol TEXT NOT NULL,
  name TEXT NOT NULL,
  cash INTEGER NOT NULL DEFAULT 0,
  quantity REAL NOT NULL,
  price REAL NOT NULL,
  -- The price is in this currency. Cost and value are in the account's.
  currency TEXT NOT NULL,
  rate REAL NOT NULL,
  cost INTEGER,
  value INTEGER NOT NULL
);
CREATE INDEX holding_day ON holdings(account_id, date);
-- Buys, sells, dividends and so on. Money put in or taken out goes in transactions instead.
CREATE TABLE trades(
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id),
  date TEXT NOT NULL,
  kind TEXT NOT NULL,
  symbol TEXT,
  name TEXT NOT NULL,
  quantity REAL NOT NULL,
  price REAL NOT NULL,
  currency TEXT NOT NULL,
  amount INTEGER NOT NULL,
  external_id TEXT NOT NULL,
  UNIQUE(account_id, external_id)
);
-- Yahoo's name for each share, or null when it has none. An exchange rate is here as USD/CAD.
CREATE TABLE tickers(
  id INTEGER PRIMARY KEY,
  symbol TEXT NOT NULL,
  currency TEXT NOT NULL,
  ticker TEXT,
  since TEXT NOT NULL,
  at TEXT,
  checked TEXT NOT NULL,
  UNIQUE(symbol, currency)
);
-- The price it really had that day. split is 4 on the day one share became four.
CREATE TABLE prices(
  ticker TEXT NOT NULL,
  date TEXT NOT NULL,
  price REAL NOT NULL,
  split REAL NOT NULL DEFAULT 1,
  PRIMARY KEY(ticker, date)
) WITHOUT ROWID;
CREATE TABLE settings(
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  value TEXT NOT NULL
);

-- Change log. Triggers generated in db.ts fill change_rows; undo replays them backwards.
CREATE TABLE batches(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  command TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  undoes INTEGER,
  undone_by INTEGER
);
CREATE TABLE change_rows(
  id INTEGER PRIMARY KEY,
  batch_id INTEGER NOT NULL REFERENCES batches(id),
  tbl TEXT NOT NULL,
  row_id INTEGER NOT NULL,
  op TEXT NOT NULL,
  old TEXT,
  new TEXT
);
CREATE INDEX change_batch ON change_rows(batch_id);
CREATE INDEX change_target ON change_rows(tbl, row_id);
CREATE TABLE ctx(id INTEGER PRIMARY KEY CHECK(id = 1), batch_id INTEGER);
INSERT INTO ctx VALUES(1, NULL);

-- Reporting views. One row per split, amounts in dollars.
CREATE VIEW v_transactions AS
SELECT t.id AS transaction_id, t.date, substr(t.date,1,7) AS month,
  a.name AS account, a.kind AS account_kind, a.currency,
  t.payee, t.raw AS description,
  c.name AS category, COALESCE(p.name, c.name) AS category_group,
  s.amount / 100.0 AS amount,
  s.amount / 100.0 * CASE WHEN a.currency = 'CAD' THEN 1 ELSE COALESCE(f.cad, 1) END AS amount_cad,
  -- Money put into an investment or a loan came from somewhere else you own, so it isn't income.
  CASE WHEN t.transfer_id IS NOT NULL OR s.to_account_id IS NOT NULL THEN 'transfer'
       WHEN c.id IS NULL AND a.kind IN ('investment', 'loan', 'asset') THEN 'transfer'
       WHEN c.id IS NULL THEN 'uncategorized' ELSE c.kind END AS kind,
  t.reviewed, b.name AS bill, COALESCE(s.memo, t.memo) AS memo
FROM splits s
JOIN transactions t ON t.id = s.transaction_id
JOIN accounts a ON a.id = t.account_id
LEFT JOIN categories c ON c.id = s.category_id
LEFT JOIN categories p ON p.id = c.parent_id
LEFT JOIN bills b ON b.id = t.bill_id
LEFT JOIN fx_rates f ON f.currency = a.currency;

CREATE VIEW v_bills AS
SELECT b.id AS bill_id, b.name, b.kind, b.amount / 100.0 AS amount, b.cadence, b.next_due,
  a.name AS account, b.ended
FROM bills b LEFT JOIN accounts a ON a.id = b.account_id;

CREATE VIEW v_holdings AS
SELECT a.name AS account, h.date, h.symbol, h.name, h.cash, h.quantity, h.price, h.currency, h.cost / 100.0 AS cost, h.value / 100.0 AS value, a.currency AS value_currency,
  h.date = (SELECT max(date) FROM holdings x WHERE x.account_id = h.account_id) AS latest
FROM holdings h JOIN accounts a ON a.id = h.account_id;
CREATE VIEW v_trades AS
SELECT a.name AS account, t.date, t.kind, t.symbol, t.name, t.quantity, t.price, t.currency, t.amount / 100.0 AS amount
FROM trades t JOIN accounts a ON a.id = t.account_id;

CREATE VIEW v_prices AS
SELECT t.symbol, t.currency, p.date, p.price FROM tickers t JOIN prices p ON p.ticker = t.ticker;
`;
