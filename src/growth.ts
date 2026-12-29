// Growing deposits by a formula.
import { z } from "zod";
import type { Db } from "./db.ts";
import { type Formula, type Vars, parseFormula } from "./formula.ts";
import { addDays, addMonths, cents, daysBetween, dollars, wholeMonths } from "./util.ts";

/** What a formula of each kind can use. */
export const VARS = {
  per_deposit: ["deposit", "days", "months", "years"],
  daily: ["balance", "deposited", "days", "years"],
  monthly: ["balance", "avg_balance", "min_balance", "deposited", "days", "years"],
};
export const mode = () =>
  z
    .enum(["per_deposit", "daily", "monthly"])
    .describe(
      `per_deposit gives the current value of one deposit, from ${VARS.per_deposit.join(", ")}. daily gives the new balance after each day, from ${VARS.daily.join(", ")}. monthly gives the new balance at each month end, from ${VARS.monthly.join(", ")}. New deposits join balance by themselves, and deposited is everything put in so far.`,
    );
export type Mode = keyof typeof VARS;

export interface Version {
  from: string;
  mode: Mode;
  formula: Formula;
  params: Vars;
}
export interface Flow {
  date: string;
  amount: number;
}

export function compile(from: string, mode: Mode, src: string, params: Vars): Version {
  for (const name of Object.keys(params)) {
    if (VARS[mode].includes(name))
      throw new Error(`'${name}' is already a built-in value, so call yours something else`);
    if (!/^[A-Za-z]\w*$/.test(name))
      throw new Error(`'${name}' isn't a usable name. Use letters, numbers and underscores`);
  }
  try {
    return { from, mode, params, formula: parseFormula(src, [...VARS[mode], ...Object.keys(params)]) };
  } catch (e) {
    throw new Error(`couldn't read the formula "${src}": ${(e as Error).message}`);
  }
}

/** Value at the start of each day, after that day's deposits. Dates must be in order. */
export function valuesAt(versions: Version[], flows: Flow[], dates: string[]): number[] {
  if (!versions.length) return dates.map((on) => flows.reduce((n, f) => n + (f.date <= on ? f.amount : 0), 0));
  return versions[0].mode === "per_deposit"
    ? dates.map((on) => perDeposit(versions, flows, on))
    : rolling(versions, flows, dates);
}

/** Each deposit grows on its own. When the formula changes, growth up to that day is kept
 *  and the new formula supplies only the growth after it. */
function perDeposit(versions: Version[], flows: Flow[], on: string): number {
  let total = 0;
  for (const f of flows) {
    if (f.date > on) continue;
    const at = (v: Version, d: string) => {
      const days = daysBetween(f.date, d);
      return v.formula({ ...v.params, deposit: f.amount, days, months: wholeMonths(f.date, d), years: days / 365 });
    };
    let value = f.amount;
    versions.forEach((v, i) => {
      const next = versions[i + 1]?.from,
        end = next && next < on ? next : on;
      if (end < f.date || end < v.from) return;
      // From day one use the formula as is, so an upfront fee counts.
      value = v.from <= f.date ? at(v, end) : value + at(v, end) - at(v, v.from);
    });
    total += value;
  }
  return total;
}

/** One balance that steps forward by day or by month, noting its value on each wanted date. */
function rolling(versions: Version[], unsorted: Flow[], dates: string[]): number[] {
  const flows = [...unsorted].sort((a, b) => (a.date < b.date ? -1 : 1)),
    out: number[] = [],
    start = flows[0]?.date;
  while (out.length < dates.length && (!start || dates[out.length] < start)) out.push(0);
  if (out.length === dates.length) return out;
  const end = dates.at(-1)!;
  if (daysBetween(start, end) > 366 * 150) throw new Error("that's more than 150 years of growth");
  let balance = 0,
    deposited = 0,
    sum = 0,
    low = Infinity,
    held = 0,
    next = 0;
  for (let d = start, age = 1; ; age++) {
    for (; flows[next]?.date <= d; next++) {
      balance += flows[next].amount;
      deposited += flows[next].amount;
    }
    while (dates[out.length] === d) out.push(balance);
    if (d >= end) return out;
    sum += balance;
    low = Math.min(low, balance);
    held++;
    const tomorrow = addDays(d, 1),
      monthEnds = tomorrow.endsWith("-01"),
      v = versions.findLast((v) => v.from <= d);
    if (v && (v.mode === "daily" || monthEnds)) {
      balance = v.formula({
        ...v.params,
        balance,
        avg_balance: sum / held,
        min_balance: low,
        deposited,
        days: v.mode === "daily" ? 1 : held,
        years: age / 365,
      });
    }
    if (monthEnds) {
      sum = 0;
      low = Infinity;
      held = 0;
    }
    d = tomorrow;
  }
}

export const formulas = (db: Db, account: number) =>
  db
    .all(
      "SELECT effective_from, mode, formula, params FROM formulas WHERE account_id = ? ORDER BY effective_from",
      account,
    )
    .map(
      (m) =>
        ({ ...m, params: JSON.parse(m.params) }) as {
          effective_from: string;
          mode: Mode;
          formula: string;
          params: Vars;
        },
    );
export const versionsOf = (db: Db, account: number) =>
  formulas(db, account).map((m) => compile(m.effective_from, m.mode, m.formula, m.params));

/** Everything that moved in or out: opening balance, transactions, and splits sent here. */
export const flowsOf = (db: Db, account: number): Flow[] =>
  db
    .all(
      `SELECT opening_date AS date, opening_balance AS amount FROM accounts WHERE id = $id AND opening_balance <> 0
   UNION ALL SELECT date, amount FROM transactions WHERE account_id = $id
   UNION ALL SELECT t.date, -s.amount FROM splits s JOIN transactions t ON t.id = s.transaction_id WHERE s.to_account_id = $id
   ORDER BY 1`,
      { id: account },
    )
    .map((f) => ({ date: f.date, amount: dollars(f.amount) }));

/** In cents, or null when the account has no formula. */
export function formulaValue(db: Db, account: number, on: string): number | null {
  const versions = versionsOf(db, account);
  return versions.length ? cents(valuesAt(versions, flowsOf(db, account), [on])[0]) : null;
}

/** About a hundred evenly spaced month steps, always including the last date. */
export function series(versions: Version[], flows: Flow[], from: string, to: string) {
  const step = Math.max(Math.ceil(wholeMonths(from, to) / 120), 1),
    dates: string[] = [];
  for (let i = 0, d = from; d < to; d = addMonths(from, ++i * step)) dates.push(d);
  dates.push(to);
  const values = valuesAt(versions, flows, dates),
    deposited = valuesAt([], flows, dates);
  return dates.map((date, i) => ({ date, value: dollars(cents(values[i])), deposited: dollars(cents(deposited[i])) }));
}
