// What a brokerage account held on any day, and what that was worth. Worked out from the
// brokerage's files, the trades between them, and share prices.
import type { Db } from "./db.ts";
import { ledgerBalance } from "./ledger.ts";
import { pair } from "./prices.ts";
import { addDays, cents, dollars, maybeDollars, today } from "./util.ts";

interface Line {
  symbol: string;
  name: string;
  cash: boolean;
  currency: string;
  quantity: number;
  cost: number | null;
}
/** `own` is the date of the brokerage's price, for a share Yahoo doesn't have. */
export interface Position extends Line {
  price: number;
  value: number;
  own: string | null;
}
interface Point {
  date: string;
  price: number;
}

/** Shares that came in or went out. A split isn't here, because Yahoo says when those happened. */
function moved(t: Record<string, any>) {
  if (!t.symbol) return 0;
  const n = Math.abs(t.quantity);
  if (/\bsell|\bsold/i.test(t.kind)) return -n;
  if (/\bbuy|\bbought|reinvest|\bdrip\b/i.test(t.kind)) return n;
  if (/transfer|contribut|deposit|withdraw/i.test(t.kind)) return /withdraw|\bout\b/i.test(t.kind) ? -n : t.quantity;
  return 0;
}

/** Works out any day from the nearest holdings file and the trades between them. Null without a holdings file. */
export function book(db: Db, account: number) {
  const days = db
    .all("SELECT DISTINCT date FROM holdings WHERE account_id = ? ORDER BY date", account)
    .map((r) => r.date as string);
  if (!days.length) return null;
  const own = db.value("SELECT currency FROM accounts WHERE id = ?", account) as string,
    last = days.at(-1)!;
  const trades = db.all(
    "SELECT date, kind, symbol, name, quantity, price, currency, amount FROM trades WHERE account_id = ? ORDER BY date, id",
    account,
  );
  const files = db.all(
    "SELECT date, symbol, name, cash, quantity, price, currency, rate, cost FROM holdings WHERE account_id = ? ORDER BY date, id",
    account,
  );
  const tickers = new Map(
    db
      .all("SELECT symbol, currency, ticker FROM tickers WHERE ticker IS NOT NULL")
      .map((t) => [`${t.symbol}|${t.currency}`, t.ticker as string]),
  );

  // Prices the brokerage gave us, for days or shares Yahoo doesn't have.
  const given = new Map<string, Point[]>();
  const give = (key: string, date: string, price: number) => {
    if (price > 0) given.set(key, [...(given.get(key) ?? []), { date, price }]);
  };
  for (const t of trades) if (moved(t)) give(`${t.symbol}|${t.currency}`, t.date, t.price);
  for (const h of files) {
    if (!h.cash) give(`${h.symbol}|${h.currency}`, h.date, h.price);
    if (h.currency !== own) give(`${pair(h.currency, own)}|${own}`, h.date, h.rate);
  }
  for (const list of given.values()) list.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  /** The newest price by that day, or the first one after it. `yahoo` is false for the brokerage's own. */
  const priceOn = (key: string, on: string): Point & { yahoo: boolean } => {
    const ticker = tickers.get(key),
      theirs =
        ticker &&
        (db.get(
          "SELECT date, price FROM prices WHERE ticker = ? AND date <= ? ORDER BY date DESC LIMIT 1",
          ticker,
          on,
        ) as Point | undefined);
    const list = given.get(key) ?? [],
      ours = list.findLast((p) => p.date <= on);
    if (theirs && !(ours && ours.date > theirs.date)) return { ...theirs, yahoo: true };
    return { ...(ours ?? list[0] ?? { date: on, price: 0 }), yahoo: false };
  };
  const rate = (currency: string, on: string) =>
    currency === own ? 1 : priceOn(`${pair(currency, own)}|${own}`, on).price;

  const splits = [
    ...new Set(
      [...files.filter((h) => !h.cash), ...trades.filter((t) => t.symbol)].map((x) => `${x.symbol}|${x.currency}`),
    ),
  ].flatMap((key) =>
    tickers.has(key)
      ? db
          .all("SELECT date, split FROM prices WHERE ticker = ? AND split <> 1", tickers.get(key))
          .map((s) => ({ key, date: s.date as string, split: s.split as number }))
      : [],
  );
  // On the day of a split, shares divide before anything trades.
  const events = [
    ...splits.map((s) => ({ ...s, trade: null })),
    ...trades.map((t) => ({ key: `${t.symbol}|${t.currency}`, date: t.date as string, split: 1, trade: t })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  function linesOn(on: string): Line[] {
    const anchor = days.find((d) => d >= on) ?? last,
      back = on < anchor,
      way = back ? -1 : 1,
      lines = new Map<string, Line>();
    for (const h of files)
      if (h.date === anchor)
        lines.set(`${h.cash ? "$" : ""}${h.symbol}|${h.currency}`, {
          symbol: h.symbol,
          name: h.name,
          cash: !!h.cash,
          currency: h.currency,
          quantity: h.quantity,
          cost: h.cost,
        });
    if (on === anchor) return [...lines.values()];
    const line = (key: string, symbol: string, name: string, cash: boolean, currency: string) =>
      lines.get(key) ?? lines.set(key, { symbol, name, cash, currency, quantity: 0, cost: cash ? null : 0 }).get(key)!;
    const money = (currency: string, n: number) => {
      line(`$${currency}|${currency}`, currency, "Cash", true, currency).quantity += n / 100;
    };
    const between = events.filter((e) => (back ? e.date > on && e.date <= anchor : e.date > anchor && e.date <= on));
    for (const e of back ? between.reverse() : between) {
      if (!e.trade) {
        const l = lines.get(e.key);
        if (l) l.quantity *= back ? 1 / e.split : e.split;
        continue;
      }
      const t = e.trade,
        n = moved(t);
      money(t.currency, way * t.amount);
      if (!n) continue;
      const l = line(e.key, t.symbol, t.name, false, t.currency);
      // Selling part of it takes that part of the cost along. Shares moved in have no known cost.
      if (!back && l.cost !== null)
        l.cost =
          n < 0
            ? l.quantity > 0
              ? l.cost * Math.max(0, 1 + n / l.quantity)
              : 0
            : /transfer|contribut|deposit/i.test(t.kind)
              ? null
              : l.cost - t.amount * rate(t.currency, t.date);
      l.quantity += way * n;
    }
    money(own, ledgerBalance(db, account, on) - ledgerBalance(db, account, anchor));
    return [...lines.values()].filter((l) => l.cash || Math.abs(l.quantity) > 1e-6);
  }

  // Taking every trade back out of the first file should leave nothing.
  const dawn = addDays(
    [
      days[0],
      ...trades.map((t) => t.date),
      ...db
        .all("SELECT min(date) AS date FROM transactions WHERE account_id = ?", account)
        .flatMap((r) => r.date ?? []),
    ].sort()[0],
    -1,
  );
  const start = linesOn(dawn),
    opening = ledgerBalance(db, account, dawn);
  return {
    /** Whether every trade before the first file is here, so earlier days can be worked out. */
    whole: start.every((l) => l.cash && Math.abs(cents(l.quantity) - (l.currency === own ? opening : 0)) <= 5),
    first: days[0],
    at(on: string) {
      let yahoo: string | null = null;
      const lines = linesOn(on),
        rows = lines.map((l): Position => {
          const p = l.cash ? { date: on, price: 1, yahoo: false } : priceOn(`${l.symbol}|${l.currency}`, on);
          if (p.yahoo && (!yahoo || p.date > yahoo)) yahoo = p.date;
          return {
            ...l,
            price: p.price,
            own: l.cash || tickers.has(`${l.symbol}|${l.currency}`) ? null : p.date,
            value: cents(l.quantity * p.price * rate(l.currency, on)),
            cost: l.cost === null ? null : Math.round(l.cost),
          };
        });
      // Cash alone needs no price.
      return {
        rows,
        total: rows.reduce((n, r) => n + r.value, 0),
        priced: lines.some((l) => !l.cash) ? (yahoo as string | null) : on,
      };
    },
  };
}
export type Book = NonNullable<ReturnType<typeof book>>;

/** What it was worth that day going by prices, or null when a statement says it better. */
export function priced(b: Book | null, on: string, statement: string | undefined) {
  // The brokerage's own total wins on its own day, unless that day isn't over yet.
  if (!b || (on < b.first && !b.whole) || (statement === on && on < today())) return null;
  const now = b.at(on);
  return now.priced && (!statement || now.priced >= statement) ? now : null;
}
/** The newest quote among an account's shares, as a time. */
export const quotedAt = (db: Db, account: number): string | null =>
  db.value(
    `SELECT max(k.at) FROM tickers k WHERE k.at IS NOT NULL AND EXISTS(SELECT 1 FROM holdings h WHERE h.account_id = $id AND h.symbol = k.symbol AND h.currency = k.currency AND NOT h.cash
     UNION ALL SELECT 1 FROM trades t WHERE t.account_id = $id AND t.symbol = k.symbol AND t.currency = k.currency)`,
    { id: account },
  ) ?? null;

/** What it holds now, every trade, and whether the two agree. `now` is the holdings at today's prices, when there are any. */
export function brokerage(db: Db, account: number, now: { rows: Position[] } | null) {
  const date = db.value("SELECT max(date) FROM holdings WHERE account_id = ?", account) as string | null;
  const rows = date
    ? db.all(
        "SELECT id, symbol, name, cash, quantity, price, currency, rate, cost, value FROM holdings WHERE account_id = ? AND date = ? ORDER BY cash, value DESC",
        account,
        date,
      )
    : [];
  const trades = db.all(
    "SELECT id, date, kind, symbol, name, quantity, price, currency, amount FROM trades WHERE account_id = ? ORDER BY date DESC, id DESC",
    account,
  );
  const own = db.value("SELECT currency FROM accounts WHERE id = ?", account);
  // Every dollar in and every trade should leave exactly the cash BMO shows. If not, some are missing.
  const off = rows.some(
    (h) =>
      h.cash &&
      Math.abs(
        cents(h.quantity) -
          (h.currency === own ? ledgerBalance(db, account, date!) : 0) -
          trades.reduce((n, t) => n + (t.currency === h.currency && t.date <= date! ? t.amount : 0), 0),
      ) > 5,
  );
  const list = now ? now.rows.sort((x, y) => Number(x.cash) - Number(y.cash) || y.value - x.value) : rows;
  return {
    // quoted is when Yahoo's prices are from. Without them everything is the brokerage's, from `date`.
    holdings: rows.length
      ? {
          date: date!,
          quoted: now && quotedAt(db, account),
          incomplete: off,
          rows: list.map((h, i) => {
            const gain = h.cost === null ? null : h.value - h.cost;
            return {
              id: i + 1,
              price_from: (now && h.own) || null,
              symbol: h.symbol,
              name: h.name,
              cash: !!h.cash,
              quantity: h.quantity,
              price: h.price,
              currency: h.currency,
              cost: maybeDollars(h.cost),
              value: dollars(h.value),
              gain: maybeDollars(gain),
              gain_percent: gain !== null && h.cost ? (gain / h.cost) * 100 : null,
            };
          }),
        }
      : null,
    trades: trades.map((t) => ({ ...t, amount: dollars(t.amount) })),
  };
}
