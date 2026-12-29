// BMO InvestorLine's two exports: MyHoldings, everything in the account on one day, and
// TransactionHistory, what happened in it.
import { basename } from "node:path";
import { byNumber, loose } from "./categorize.ts";
import { records } from "./csv.ts";
import type { Db } from "./db.ts";
import { investment } from "./invest.ts";
import { insertTx, link, markReviewed } from "./ledger.ts";
import { MONTHS, cents, count, daysBetween, dollars, nameOf, realDate, show, tidy } from "./util.ts";

interface Holding {
  symbol: string;
  name: string;
  cash: boolean;
  quantity: number;
  price: number;
  currency: string;
  rate: number;
  gain: number | null;
  cad: number;
}
interface Row {
  date: string;
  kind: string;
  name: string;
  symbol: string | null;
  quantity: number;
  price: number;
  currency: string;
  amount: number;
  key: string;
}
export type BrokerFile = { number: string | null; plan: string | null } & (
  { kind: "holdings"; date: string; holdings: Holding[]; usd: number | null } | { kind: "activity"; rows: Row[] }
);

const PLANS = /\b(TFSA|FHSA|RRSP|RRIF|RESP|RDSP|LIRA|LIF|MARGIN)\b/i;
/** Money crossing the edge of the account, as opposed to moving around inside it. */
const CROSSES = /contribut|withdraw|deposit|transfer|\beft\b|grant/i;
const INSIDE =
  /\bbuy|\bsell|\bbought|\bsold|dividend|distribution|interest|foreign exchange|\btax\b|\bfee|commission|reinvest|split/i;

const number = (s: string | undefined, what: string) => {
  const n = Number((s ?? "").replace(/[$,\s]/g, "") || 0);
  if (!Number.isFinite(n)) throw new Error(`couldn't read "${s}" as ${what}. BMO may have changed this file`);
  return n;
};

/** Reads cells by heading. A comma in a name isn't quoted, so extra cells belong to the name. */
function table(head: string[], name: string) {
  const at = head.indexOf(name);
  return (r: string[]) => {
    const extra = Math.max(r.length - head.length, 0),
      cells = extra ? [...r.slice(0, at), r.slice(at, at + extra + 1).join(", "), ...r.slice(at + extra + 1)] : r;
    return (heading: string) => {
      const i = head.indexOf(heading);
      if (i < 0) throw new Error(`this file has no "${heading}" column. BMO may have changed it`);
      return cells[i] ?? "";
    };
  };
}

/** Null when it isn't one of these files. */
export function brokerFile(text: string, path?: string | null): BrokerFile | null {
  const recs = records(text),
    first = recs[0]?.join(",") ?? "";
  const title = /^Portfolio report for (.*?) ?account # ?(\d+) as of \w{3} (\w{3}) (\d{1,2}) (\d{4})/.exec(first);
  if (title) return holdings(recs, title);
  const at = recs
    .slice(0, 5)
    .findIndex((r) => ["Activity Description", "Transaction Date", "Total Amount"].every((h) => r.includes(h)));
  if (at < 0) return null;
  const seen = new Map<string, number>(),
    row = table(recs[at], "Description");
  const rows = recs
    .slice(at + 1)
    .filter((r) => !/^-+$/.test(r[0]))
    .map((r): Row => {
      const c = row(r),
        date = c("Transaction Date"),
        amount = cents(number(c("Total Amount"), "an amount"));
      if (!realDate(date)) throw new Error(`couldn't read the date on this line: ${r.join(",").slice(0, 80)}`);
      // Two orders on one day can look the same, so repeats are numbered.
      const id = [
          date,
          c("Settlement Date"),
          c("Activity Description"),
          c("Description"),
          c("Symbol"),
          c("Quantity"),
          c("Price"),
          amount,
          c("Total Currency"),
        ].join("|"),
        n = (seen.get(id) ?? 0) + 1;
      seen.set(id, n);
      return {
        date,
        kind: tidy(c("Activity Description")),
        name: tidy(c("Description")),
        symbol: c("Symbol") || null,
        quantity: number(c("Quantity"), "a number of shares"),
        price: number(c("Price"), "a price"),
        currency: c("Total Currency") || "CAD",
        amount,
        key: n > 1 ? `${id}|${n}` : id,
      };
    });
  // Only the file's name says which account it is, though contributions often name the plan.
  const named = path ? (/_(\d{6,})\b/.exec(basename(path))?.[1] ?? null) : null;
  return {
    kind: "activity",
    number: named,
    plan:
      rows
        .map((r) => PLANS.exec(r.name)?.[1])
        .find(Boolean)
        ?.toUpperCase() ?? null,
    rows,
  };
}

function holdings(recs: string[][], [, plan, account, month, day, year]: RegExpExecArray): BrokerFile {
  const date = `${year}-${String(MONTHS.indexOf(month.toLowerCase()) + 1).padStart(2, "0")}-${day.padStart(2, "0")}`;
  const cash = recs.findIndex((r) => r[0] === "Currency"),
    head = recs.findIndex((r) => r[0] === "Symbol");
  if (!realDate(date) || cash < 0) throw new Error("couldn't read this holdings file. BMO may have changed it");
  const usd = Number(/1 USD ?= ?([\d.]+)/.exec(recs.at(-1)!.join(","))?.[1]) || null;
  const rate = (currency: string) => {
    if (currency === "CAD") return 1;
    if (currency === "USD" && usd) return usd;
    throw new Error(`this file has ${currency} in it but no exchange rate for it`);
  };
  const out: Holding[] = [];
  for (const r of recs.slice(cash + 1)) {
    if (!/^[A-Z]{3}$/.test(r[0])) break;
    // What's left once trades that haven't settled are paid for, since their shares are already listed.
    const amount = number(r[3] || r[2], "an amount of cash"),
      same = out.find((h) => h.symbol === r[0]);
    if (same) {
      same.quantity += amount;
      same.cad += amount * same.rate;
    } else
      out.push({
        symbol: r[0],
        name: "Cash",
        cash: true,
        quantity: amount,
        price: 1,
        currency: r[0],
        rate: rate(r[0]),
        gain: null,
        cad: amount * rate(r[0]),
      });
  }
  if (head >= 0) {
    const row = table(recs[head], "Security Description");
    for (const r of recs.slice(head + 1)) {
      if (r.length < 9) break;
      const c = row(r),
        currency = c("Settlement Currency") || "CAD",
        quantity = number(c("Quantity"), "a number of shares"),
        price = number(c("Current price"), "a price"),
        value = number(c("Market Value"), "a value"),
        x = rate(currency);
      // BMO lists market value in Canadian dollars whatever the stock trades in. Check, in case that's a setting.
      const plain = x !== 1 && Math.abs(value - quantity * price) < Math.abs(value) * 0.005;
      out.push({
        symbol: c("Symbol").replace(/:[A-Z]+$/, ""),
        name: tidy(c("Security Description")),
        cash: false,
        quantity,
        price,
        currency,
        rate: x,
        gain: number(c("Unrealized gain/loss $"), "a gain") * (plain ? x : 1),
        cad: plain ? value * x : value,
      });
    }
  }
  return {
    kind: "holdings",
    number: account,
    plan: PLANS.exec(plan)?.[1].toUpperCase() ?? null,
    date,
    holdings: out,
    usd,
  };
}

/** By its number once that's known, and before that by the kind of plan in its name. */
export function brokerAccount(db: Db, file: BrokerFile): number | null {
  const known = file.number && db.value("SELECT id FROM accounts WHERE number = ?", file.number);
  if (known) return known;
  if (!file.plan) return null;
  const fits = db
    .all(
      "SELECT id, name FROM accounts WHERE kind = 'investment' AND closed = 0 AND ($number IS NULL OR number IS NULL)",
      { number: file.number },
    )
    .filter((a) => PLANS.exec(a.name)?.[1].toUpperCase() === file.plan);
  return fits.length === 1 ? fits[0].id : null;
}

function check(db: Db, account: number, file: BrokerFile): string {
  const kind = db.value("SELECT kind FROM accounts WHERE id = ?", account);
  if (kind !== "investment")
    throw new Error(`this file is from an investment account, and ${nameOf(db, "accounts", account)} isn't one`);
  const { name } = investment(db, account),
    mine = db.value("SELECT number FROM accounts WHERE id = ?", account),
    whose = file.number && db.value("SELECT id FROM accounts WHERE number = ?", file.number);
  if ((whose && whose !== account) || (file.number && mine && mine !== file.number)) {
    throw new Error(
      `this file is for the account ending in ${file.number!.slice(-4)}, which ${whose ? `is ${nameOf(db, "accounts", whose)}` : `isn't ${name}`}`,
    );
  }
  return name;
}

/** From the file's Canadian dollars to the account's own currency. */
function values(db: Db, account: number, file: BrokerFile & { kind: "holdings" }) {
  const currency = db.value("SELECT currency FROM accounts WHERE id = ?", account),
    per = currency === "CAD" ? 1 : currency === "USD" ? file.usd : null;
  if (!per) throw new Error(`this file has no exchange rate for ${currency}`);
  const rows = file.holdings.map((h) => ({
    ...h,
    rate: h.rate / per,
    value: cents(h.cad / per),
    cost: h.gain === null ? null : cents(h.cad / per) - cents(h.gain / per),
  }));
  return { rows, total: cents(file.holdings.reduce((n, h) => n + h.cad, 0) / per) };
}

function sort(db: Db, account: number, rows: Row[]) {
  const currency = db.value("SELECT currency FROM accounts WHERE id = ?", account) as string,
    warnings = new Set<string>();
  const into = (r: Row) => {
    if (r.currency === currency) return r.amount;
    const rate = db.value(
      "SELECT rate FROM holdings WHERE account_id = ? AND currency = ? ORDER BY date DESC LIMIT 1",
      account,
      r.currency,
    );
    if (!rate)
      throw new Error(
        `there's a ${r.kind.toLowerCase()} in ${r.currency} here. Import the holdings file first, because it has the exchange rate`,
      );
    return Math.round(r.amount * rate);
  };
  const has = (table: string, key: string) =>
    !!db.value(`SELECT 1 FROM ${table} WHERE account_id = ? AND external_id = ?`, account, key);
  // Deposits already here without BMO's row behind them: typed in, or matched from the bank.
  const others = db.all(
    `SELECT date, amount FROM transactions WHERE account_id = $id AND external_id IS NULL
     UNION ALL SELECT t.date, -s.amount FROM splits s JOIN transactions t ON t.id = s.transaction_id WHERE s.to_account_id = $id`,
    { id: account },
  ) as { date: string; amount: number }[];
  const flows: (Row & { here: boolean })[] = [],
    trades: (Row & { here: boolean })[] = [];
  for (const r of rows) {
    if (CROSSES.test(r.kind) && !r.symbol && r.amount) {
      const amount = into(r),
        known = has("transactions", r.key),
        same = known
          ? undefined
          : others
              .filter((d) => d.amount === amount && Math.abs(daysBetween(d.date, r.date)) <= 5)
              .sort((x, y) => Math.abs(daysBetween(x.date, r.date)) - Math.abs(daysBetween(y.date, r.date)))[0];
      if (same) others.splice(others.indexOf(same), 1);
      flows.push({ ...r, amount, here: known || !!same });
      continue;
    }
    if (!INSIDE.test(r.kind))
      warnings.add(
        r.symbol && CROSSES.test(r.kind)
          ? `Shares of ${r.symbol} were moved in or out. Cilantro lists that but doesn't count it as money you put in.`
          : `Cilantro hasn't seen "${r.kind}" before. It's listed, but not counted as money you put in or took out.`,
      );
    trades.push({ ...r, here: has("trades", r.key) });
  }
  return { flows, trades, warnings: [...warnings] };
}

const numberOf = (db: Db, account: number, file: BrokerFile): string | null =>
  file.number ?? db.value("SELECT number FROM accounts WHERE id = ?", account) ?? null;

export function brokerPreview(db: Db, account: number, file: BrokerFile) {
  check(db, account, file);
  if (file.kind === "holdings") {
    const { rows, total } = values(db, account, file);
    return {
      kind: file.kind,
      date: file.date,
      value: dollars(total),
      replaces: !!db.value("SELECT 1 FROM valuations WHERE account_id = ? AND date = ?", account, file.date),
      warnings: db.value("SELECT 1 FROM formulas WHERE account_id = ?", account)
        ? ["This account has a formula, and that still decides what it's worth."]
        : [],
      holdings: rows.map((h) => ({
        symbol: h.symbol,
        name: h.name,
        cash: h.cash,
        quantity: h.quantity,
        value: dollars(h.value),
      })),
    };
  }
  const { flows, trades, warnings } = sort(db, account, file.rows),
    fresh = flows.filter((f) => !f.here),
    id = numberOf(db, account, file),
    dates = file.rows.map((r) => r.date).sort();
  return {
    kind: file.kind,
    from: dates[0] ?? null,
    to: dates.at(-1) ?? null,
    deposits: fresh.length,
    put_in: dollars(fresh.reduce((n, f) => n + f.amount, 0)),
    trades: trades.filter((r) => !r.here).length,
    already_there: [...flows, ...trades].filter((r) => r.here).length,
    bank_matches: id ? byNumber(db, account, id, [...loose(db, account), ...fresh]).length : 0,
    warnings,
  };
}

export function brokerCommit(db: Db, account: number, file: BrokerFile) {
  const name = check(db, account, file);
  if (file.number) db.run("UPDATE accounts SET number = ? WHERE id = ?", file.number, account);
  if (file.kind === "holdings") {
    const { rows, total } = values(db, account, file);
    db.run("DELETE FROM holdings WHERE account_id = ? AND date = ?", account, file.date);
    for (const h of rows) {
      db.run(
        "INSERT INTO holdings(account_id, date, symbol, name, cash, quantity, price, currency, rate, cost, value) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        account,
        file.date,
        h.symbol,
        h.name,
        h.cash,
        h.quantity,
        h.price,
        h.currency,
        h.rate,
        h.cost,
        h.value,
      );
    }
    db.run(
      "INSERT INTO valuations(account_id, date, value) VALUES(?, ?, ?) ON CONFLICT(account_id, date) DO UPDATE SET value = excluded.value",
      account,
      file.date,
      total,
    );
    return {
      summary: `Imported ${count(rows.filter((h) => !h.cash).length, "holding")} into ${name}, worth ${show(total)} on ${file.date}`,
      value: dollars(total),
    };
  }
  const { flows, trades, warnings } = sort(db, account, file.rows),
    fresh = flows.filter((f) => !f.here).sort((x, y) => (x.date < y.date ? -1 : 1)),
    added = trades.filter((r) => !r.here);
  for (const f of fresh) {
    const raw = f.name || f.kind,
      tx = insertTx(db, { account_id: account, date: f.date, amount: f.amount, raw, external_id: f.key });
    db.run(
      "UPDATE transactions SET payee = ? WHERE id = ?",
      (raw[0] + raw.slice(1).toLowerCase()).replace(PLANS, (p) => p.toUpperCase()),
      tx,
    );
    markReviewed(db, tx, "import");
  }
  for (const r of added.reverse()) {
    db.run(
      "INSERT INTO trades(account_id, date, kind, symbol, name, quantity, price, currency, amount, external_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      account,
      r.date,
      r.kind,
      r.symbol,
      r.name,
      r.quantity,
      r.price,
      r.currency,
      r.amount,
      r.key,
    );
  }
  const id = numberOf(db, account, file),
    pairs = id ? byNumber(db, account, id, loose(db, account)) : [];
  for (const p of pairs) link(db, p.bank, p.deposit.id, "transfer");
  return {
    summary: `Imported ${count(fresh.length, "deposit")} and ${count(added.length, "other transaction")} into ${name}${pairs.length ? `, and matched ${count(pairs.length, "bank transfer")}` : ""}`,
    deposits: fresh.length,
    trades: added.length,
    bank_matches: pairs.length,
    already_there: file.rows.length - fresh.length - added.length,
    warnings,
  };
}
