// Share prices and exchange rates from Yahoo Finance. It sees the symbols, and nothing else.
import { z } from "zod";
import type { Db } from "./db.ts";
import { type In, addDays, args, count, daysBetween, opt } from "./util.ts";

const FRESH = 15 * 60_000,
  DAY = 86_400_000;
/** Exchange rates sit beside the shares, under names like USD/CAD. */
export const pair = (from: string, to: string) => `${from}/${to}`;
const pricesOn = (db: Db) => db.value("SELECT value FROM settings WHERE name = 'prices'") !== "off";

// ---------- asking Yahoo ----------

interface Bar {
  date: string;
  price: number;
  split: number;
}
interface Quote {
  currency: string;
  at: string;
  bars: Bar[];
}

/** What a share really sold for each day. Yahoo rewrites old prices after a split, so that gets put back. */
export function readChart(json: any): Quote | null {
  const r = json?.chart?.result?.[0],
    meta = r?.meta;
  if (!meta?.currency || !meta.regularMarketTime) return null;
  const on = (seconds: number) => new Date((seconds + (meta.gmtoffset ?? 0)) * 1000).toISOString().slice(0, 10);
  const splits = Object.values(
    (r.events?.splits ?? {}) as Record<string, { date: number; numerator: number; denominator: number }>,
  )
    .map((s) => ({ date: on(s.date), ratio: s.numerator / s.denominator }))
    .filter((s) => s.ratio > 0 && Number.isFinite(s.ratio));
  const times = (r.timestamp ?? []) as number[],
    closes = (r.indicators?.quote?.[0]?.close ?? []) as (number | null)[],
    days = new Map<string, number>();
  times.forEach((t, i) => {
    if (closes[i]) days.set(on(t), closes[i]);
  });
  if (meta.regularMarketPrice) days.set(on(meta.regularMarketTime), meta.regularMarketPrice);
  const product = (list: { ratio: number }[]) => list.reduce((n, s) => n * s.ratio, 1);
  return {
    currency: meta.currency,
    at: new Date(meta.regularMarketTime * 1000).toISOString(),
    bars: [...days].map(([date, price]) => ({
      date,
      price: price * product(splits.filter((s) => s.date > date)),
      split: product(splits.filter((s) => s.date === date)),
    })),
  };
}

/** Yahoo can't be reached or is having trouble. Trying again later is all there is to do. */
export class Unavailable extends Error {}

/** Null when Yahoo has nothing by that name. */
async function ask(ticker: string, from: string): Promise<Quote | null> {
  const url = new URL(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}`);
  url.searchParams.set("period1", String(Date.parse(from) / 1000));
  url.searchParams.set("period2", String(Math.floor(Date.now() / 1000)));
  url.searchParams.set("interval", "1d");
  url.searchParams.set("events", "split");
  const unreachable = () => {
    throw new Unavailable("couldn't reach Yahoo Finance");
  };
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(15_000) }).catch(
    unreachable,
  );
  if ([400, 404, 422].includes(r.status)) return null;
  if (!r.ok) throw new Unavailable(`Yahoo Finance answered with error ${r.status}`);
  const text = await r.text().catch(unreachable);
  return readChart(JSON.parse(text));
}

/** Names to try, likeliest first: Toronto, TSX Venture, Cboe Canada, then the CSE. */
export function guesses(symbol: string, currency: string): string[] {
  const s = symbol
    .toUpperCase()
    .replace(/[./ ]PR[./ ]?([A-Z])$/, "-P$1")
    .replace(/[./ ]/g, "-");
  return currency === "CAD" ? [".TO", ".V", ".NE", ".CN"].map((x) => s + x) : currency === "USD" ? [s, `${s}.TO`] : [];
}

interface Want {
  symbol: string;
  currency: string;
  since: string;
  from: string;
  ticker: string | null;
  near: { date: string; price: number } | null;
}
interface Got extends Want {
  quote: Quote | null;
}

/** What to ask for now: anything new, and anything you still own that's over 15 minutes old. */
export function wanted(db: Db, everything = false): Want[] {
  if (!pricesOn(db)) return [];
  const rows = db.all(
    `SELECT h.account_id, h.date, h.symbol, h.cash, h.currency, h.price, a.currency AS own FROM holdings h JOIN accounts a ON a.id = h.account_id
     UNION ALL SELECT t.account_id, t.date, t.symbol, t.symbol IS NULL, t.currency, t.price, a.currency FROM trades t JOIN accounts a ON a.id = t.account_id
     ORDER BY 2`,
  );
  const latest = new Map(
    db
      .all("SELECT account_id, max(date) AS date FROM holdings GROUP BY account_id")
      .map((r) => [r.account_id, r.date as string]),
  );
  const all = new Map<string, { symbol: string; currency: string; first: string; held: boolean; near: Want["near"] }>();
  const add = (symbol: string, currency: string, date: string, held: boolean, price: number | null) => {
    const key = `${symbol}|${currency}`,
      x = all.get(key) ?? { symbol, currency, first: date, held: false, near: null };
    x.held ||= held;
    if (price) x.near = { date, price };
    all.set(key, x);
  };
  for (const r of rows) {
    // Without a holdings file there's nothing to put a price on yet.
    if (!latest.has(r.account_id)) continue;
    const held = r.date >= latest.get(r.account_id)!;
    if (!r.cash && r.price > 0) add(r.symbol, r.currency, r.date, held, r.price);
    if (r.currency !== r.own) add(pair(r.currency, r.own), r.own, r.date, held, null);
  }
  const now = Date.now(),
    out: Want[] = [];
  for (const x of all.values()) {
    // A week early, so there's a price even when the first day was a holiday.
    const known = db.get(
        "SELECT ticker, since, checked FROM tickers WHERE symbol = ? AND currency = ?",
        x.symbol,
        x.currency,
      ),
      since = addDays(x.first, -7),
      age = known ? now - Date.parse(known.checked) : Infinity;
    const older = !known || since < known.since;
    if (!older && !(everything && x.held) && age < (known.ticker ? (x.held ? FRESH : Infinity) : DAY)) continue;
    const last =
      !older && known.ticker ? db.value("SELECT max(date) FROM prices WHERE ticker = ?", known.ticker) : null;
    out.push({
      symbol: x.symbol,
      currency: x.currency,
      since,
      from: last ? addDays(last, -5) : since,
      ticker: known?.ticker ?? null,
      near: x.near,
    });
  }
  return out;
}

/** The same letters can be another company on another exchange, so its price has to be close to what the brokerage said. */
function same(q: Quote, w: Want) {
  if (q.currency !== w.currency) return false;
  const bar = w.near && q.bars.findLast((b) => b.date <= w.near!.date);
  return !w.near || (!!bar && daysBetween(bar.date, w.near.date) <= 7 && Math.abs(bar.price / w.near.price - 1) < 0.15);
}

async function find(w: Want): Promise<Got> {
  if (w.ticker) return { ...w, quote: await ask(w.ticker, w.from) };
  for (const ticker of w.symbol.includes("/") && !w.near
    ? [`${w.symbol.replace("/", "")}=X`]
    : guesses(w.symbol, w.currency)) {
    const quote = await ask(ticker, w.from);
    if (quote && same(quote, w)) return { ...w, ticker, quote };
  }
  return { ...w, quote: null };
}
export const fetchPrices = (list: Want[]) => Promise.all(list.map(find));

export function savePrices(db: Db, got: Got[]) {
  const now = new Date().toISOString();
  for (const g of got) {
    db.run(
      `INSERT INTO tickers(symbol, currency, ticker, since, at, checked) VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(symbol, currency) DO UPDATE SET ticker = excluded.ticker, since = min(since, excluded.since), at = COALESCE(excluded.at, at), checked = excluded.checked`,
      g.symbol,
      g.currency,
      g.ticker,
      g.since,
      g.quote?.at,
      now,
    );
    for (const b of g.quote?.bars ?? [])
      db.run(
        "INSERT INTO prices(ticker, date, price, split) VALUES(?, ?, ?, ?) ON CONFLICT DO UPDATE SET price = excluded.price, split = excluded.split",
        g.ticker,
        b.date,
        b.price,
        b.split,
      );
  }
}

// ---------- commands ----------

export const PriceRefresh = args({});
export async function priceFetch(db: Db) {
  if (!pricesOn(db)) throw new Error("share prices are turned off in Settings");
  return fetchPrices(wanted(db, true));
}
export function priceRefresh(db: Db, _: In<typeof PriceRefresh>, got: Got[]) {
  savePrices(db, got);
  return { summary: `Got ${count(got.filter((g) => g.quote).length, "price")} from Yahoo Finance`, ...priceList(db) };
}

export const PriceSet = args({ on: opt(z.boolean(), "False stops asking Yahoo Finance. Prices already saved stay.") });
export function priceSet(db: Db, a: In<typeof PriceSet>) {
  const on = a.on ?? true;
  db.run(
    "INSERT INTO settings(name, value) VALUES('prices', ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value",
    on ? "on" : "off",
  );
  return { summary: `Turned share prices ${on ? "on" : "off"}`, on };
}

export const priceList = (db: Db) => ({
  on: pricesOn(db),
  prices: db.all(
    `SELECT t.symbol, t.currency, t.ticker AS yahoo, (SELECT price FROM prices p WHERE p.ticker = t.ticker ORDER BY date DESC LIMIT 1) AS price, t.at FROM tickers t ORDER BY t.symbol, t.currency`,
  ),
});
