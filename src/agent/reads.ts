// What agents can look up. Answers are short, use names, and leave out empty fields.
import { z } from "zod";
import { accountList } from "../accounts.ts";
import { BillList, billCandidates, billList } from "../bills.ts";
import { categoryList } from "../categories.ts";
import { inboxList, ruleList, transferCandidates } from "../categorize.ts";
import type { Db } from "../db.ts";
import { ImportFile, importIdentify, importPreview } from "../import.ts";
import { DepositCandidates, FormulaPreview, depositCandidates, formulaPreview, investmentGet } from "../invest.ts";
import { LoanGet, loanGet } from "../loans.ts";
import { priceList } from "../prices.ts";
import { Query, TableArgs, query, reportList, reportNetWorth, reportRun, reportTable } from "../reports.ts";
import { TransactionSearch, transactionSearch } from "../search.ts";
import * as state from "../status.ts";
import { type In, addMonths, args, date, nameOf, opt, round2, today } from "../util.ts";
import { closest, find, groupKey, maybe, optRef, ref } from "./names.ts";

type Row = Record<string, any>;
const pick = (r: Row, ...keys: string[]): Row => Object.fromEntries(keys.map((k) => [k, r[k]]));
const limit = (most: number, usual: number) => opt(z.number().int().min(1).max(most), `Defaults to ${usual}.`);

/** At most `n` evenly spaced points, always with the last one. */
function thin<T>(points: T[], n = 24): T[] {
  const step = Math.ceil(points.length / n);
  return points.filter((_, i) => (points.length - 1 - i) % step === 0);
}

// ---------- start here ----------

export function status(db: Db) {
  const s: Row = state.status(db),
    accounts: Row[] = accountList(db).accounts,
    { on, prices } = priceList(db);
  const owned = accounts.filter((a) => a.to_cad !== null);
  return {
    today: s.today,
    net_worth_cad: round2(owned.reduce((n, a) => n + a.balance * a.to_cad, 0)),
    accounts: accounts.map((a) => ({
      name: a.name,
      kind: a.kind,
      institution: a.institution,
      balance: a.balance,
      currency: a.currency === "CAD" ? null : a.currency,
      needs_exchange_rate: a.to_cad === null || null,
      last_transaction: a.last_transaction,
      has_formula: a.has_formula || null,
      needs_loan_save: (a.kind === "loan" && !a.has_loan) || null,
      closed: a.closed || null,
    })),
    transactions: s.transactions,
    inbox: {
      waiting: s.inbox_waiting,
      with_a_suggestion: db.value(
        "SELECT count(*) FROM transactions WHERE reviewed = 0 AND suggested_category_id IS NOT NULL",
      ),
    },
    bills_late: s.bills_late.map((b: Row) => pick(b, "name", "amount", "next_due")),
    bills_due_soon: s.bills_due_soon.map((b: Row) => pick(b, "name", "amount", "next_due")),
    share_prices: {
      on,
      newest: prices
        .map((p) => p.at)
        .sort()
        .at(-1),
    },
    last_change_id: s.last_change_id,
  };
}

/** Group names with the categories inside each one. */
export function categories(db: Db) {
  const all = categoryList(db).categories;
  const groups = (kind: string) =>
    Object.fromEntries(
      all
        .filter((g) => !g.parent_id && g.kind === kind)
        .map((g) => [g.name, all.filter((c) => c.parent_id === g.id).map((c) => c.name)]),
    );
  return { expense: groups("expense"), income: groups("income") };
}

// ---------- transactions ----------

const part = (s: Row) => ({ category: s.category, moved_to: s.to_account, memo: s.memo });
/** Where the money went: linked to another account, in several parts, or in one place. */
function filing(t: Row): Row {
  if (t.transfer_id) return { transfer_with: t.transfer_account };
  if (t.splits.length > 1) return { parts: t.splits.map((s: Row) => ({ amount: s.amount, ...part(s) })) };
  const { memo, ...where } = part(t.splits[0]);
  return { ...where, ...(memo && { memo }) };
}
const said = (t: Row) => (t.description.toLowerCase() === t.payee.toLowerCase() ? null : t.description);
const transaction = (t: Row) => ({
  id: t.id,
  date: t.date,
  payee: t.payee,
  amount: t.amount,
  account: t.account,
  description: said(t),
  memo: t.memo,
  ...filing(t),
  bill: t.bill,
  waiting: !t.reviewed || null,
  suggested: t.suggested,
});

const UNCATEGORIZED = "uncategorized";
const TRANSFER = "transfer";
export const SearchArgs = TransactionSearch.omit({
  accounts: true,
  categories: true,
  payee: true,
  merchant_id: true,
  bill_id: true,
  limit: true,
}).extend({
  account: optRef("Includes money moved into it from another account."),
  category: optRef('A group includes everything inside it. Also takes "Uncategorized" and "Transfer".'),
  merchant: optRef(),
  bill: optRef(),
  reviewed: opt(z.boolean(), "False is what's waiting in the inbox."),
  limit: limit(1000, 50),
});
export function search(db: Db, { account, category, merchant, bill, ...a }: In<typeof SearchArgs>) {
  const size = a.limit ?? 50,
    seen = (a.offset ?? 0) + size;
  const { total, sum, transactions } = transactionSearch(db, {
    ...a,
    limit: size,
    accounts: account == null ? null : { ids: [find(db, "account", account)] },
    categories: category == null ? null : { ids: [categoryOr(db, category)] },
    merchant_id: maybe(db, "merchant", merchant),
    bill_id: maybe(db, "bill", bill),
  });
  return { total, sum, transactions: transactions.map(transaction), next_offset: seen < total ? seen : null };
}
/** Search has numbers of its own for the two things that aren't categories. */
function categoryOr(db: Db, given: string | number) {
  const text = String(given).trim().toLowerCase();
  if (text === UNCATEGORIZED) return 0;
  if (text === TRANSFER) return -1;
  return find(db, "category", given);
}

// ---------- the inbox ----------

export const InboxArgs = args({
  limit: limit(500, 40),
  offset: opt(z.number().int().min(0), "Groups to skip."),
  each: opt(z.number().int().min(1), "Most transactions to show from each group. Defaults to 3."),
});
export function inbox(db: Db, a: In<typeof InboxArgs>) {
  const start = a.offset ?? 0,
    end = start + (a.limit ?? 40),
    each = a.each ?? 3;
  // Reads more than it shows, so the few it does show can be different from each other.
  const { waiting, groups_total, groups } = inboxList(db, { limit: end, each: Math.max(each, 50) });
  return {
    waiting,
    groups_total,
    groups: groups.slice(start).map((g) => ({
      group: groupKey(g.merchant_id, g.transactions[0].amount),
      merchant: g.merchant,
      count: g.count,
      sum: g.sum,
      suggested: g.suggested,
      confidence: g.confidence,
      reason: g.reason,
      transactions: varied(g.transactions, each).map((t) => ({
        ...pick(t, "id", "date", "amount", "account"),
        description: said(t),
      })),
    })),
    next_offset: end < groups_total ? end : null,
    possible_transfers: start
      ? null
      : transferCandidates(db).candidates.map(({ from, to }) => ({
          from: pick(from, "id", "date", "amount", "account", "payee"),
          to: pick(to, "id", "date", "amount", "account", "payee"),
        })),
  };
}
/** The newest `n`, but one of each description before any repeats. */
function varied(rows: Row[], n: number) {
  const seen = new Set<string>();
  const first = rows.filter((r) => !seen.has(r.description) && seen.add(r.description));
  const keep = new Set([...new Set([...first, ...rows])].slice(0, n));
  return rows.filter((r) => keep.has(r));
}

export const RuleArgs = args({ text: opt(z.string(), "Only rules and merchants with this in them.") });
export function rules(db: Db, a: In<typeof RuleArgs>) {
  const { rules, learned } = ruleList(db),
    text = a.text?.trim().toLowerCase() ?? "";
  const matches = (...words: (string | null)[]) => words.some((w) => w?.toLowerCase().includes(text));
  const wanted = learned.filter((l) => matches(l.merchant, l.category));
  /** Merchant names under the category they go to. */
  const byCategory = (automatic: boolean) => {
    const groups = Map.groupBy(
      wanted.filter((l) => l.automatic === automatic),
      (l) => l.category,
    );
    const name = (l: (typeof wanted)[number]) => (l.money_in ? `${l.merchant} (money in)` : l.merchant);
    return Object.fromEntries([...groups].map(([category, list]) => [category, list.map(name)]));
  };
  return {
    rules: rules
      .filter((r: Row) => matches(r.contains, r.category, r.to_account, r.payee))
      .map(({ category_id: _, account_id: __, to_account_id: ___, to_account, ...r }: Row) => ({
        ...r,
        moved_to: to_account,
      })),
    learned: { files_automatically: byCategory(true), only_suggests: byCategory(false) },
  };
}

// ---------- bills ----------

export const BillArgs = BillList;
export function bills(db: Db, a: In<typeof BillArgs>) {
  const { bills, monthly_total } = billList(db, a);
  return {
    bills: bills.map((b) => ({
      ...pick(b, "id", "name", "kind", "amount", "cadence", "next_due", "state", "account", "last_paid"),
      last_amount: b.amount_changed ? b.last_amount : null,
    })),
    monthly_total,
    might_be_bills: billCandidates(db).candidates.map((c) => ({
      merchant: c.name,
      ...pick(c, "kind", "amount", "cadence", "times_seen", "last_date", "next_due"),
      amount_varies: c.amount_varies || null,
      account: nameOf(db, "accounts", c.account_id),
    })),
  };
}

// ---------- importing ----------

export const FileArgs = ImportFile.omit({ account_id: true }).extend({
  account: optRef("Can be left out for a brokerage file from an account it has seen before."),
});
/** The account to import into: the one named, or the one a brokerage file says it's from. */
export function importTarget(db: Db, { account, ...file }: In<typeof FileArgs>): In<typeof ImportFile> {
  if (account != null) return { ...file, account_id: find(db, "account", account) };
  const { kind, account_id } = importIdentify(db, { path: file.path, content: file.content });
  if (account_id) return { ...file, account_id };
  const accounts: Row[] = accountList(db).accounts;
  const fits = accounts.filter((a) => !a.closed && (kind === "bank" || a.kind === "investment"));
  const what = kind === "bank" ? "a bank file" : `a brokerage's ${kind} file`;
  throw new Error(
    `this is ${what}. Say which account it's for: ${fits.map((a) => a.name).join(", ") || "none fit yet, so add one with account_save"}`,
  );
}
export function preview(db: Db, a: In<typeof FileArgs>) {
  const target = importTarget(db, a);
  return { account: nameOf(db, "accounts", target.account_id), ...importPreview(db, target) };
}

// ---------- investments and loans ----------

export const InvestmentArgs = args({
  account: ref(),
  months_ahead: opt(z.number().int().min(1).max(600), "Also project this far ahead. Needs a formula."),
  full: opt(
    z.boolean(),
    "Every deposit, trade and statement, and the value over time. Otherwise the newest 10 of each.",
  ),
});
export function investment(db: Db, a: In<typeof InvestmentArgs>) {
  const all = investmentGet(db, { account_id: find(db, "account", a.account), months_ahead: a.months_ahead ?? 0 });
  if (a.months_ahead && !all.formulas.length)
    throw new Error(`${all.name} has no formula, so there's nothing to project. Set one with formula_save`);
  const now = today();
  const newestFirst = (rows: Row[]) => [...rows].sort((x, y) => (x.date < y.date ? 1 : x.date > y.date ? -1 : 0));
  const some = (rows: Row[]) => newestFirst(rows).slice(0, a.full ? undefined : 10);
  return {
    ...pick(all, "name", "value", "deposited", "growth", "formulas"),
    holdings: all.holdings && {
      ...pick(all.holdings, "date", "quoted"),
      incomplete: all.holdings.incomplete || null,
      rows: all.holdings.rows.map(({ id: _, cash, gain_percent, ...h }) => ({
        ...h,
        cash: cash || null,
        gain_percent: gain_percent === null ? null : round2(gain_percent),
      })),
    },
    deposits_total: all.deposits.length,
    deposits: some(all.deposits).map((d) => ({
      ...pick(d, "date", "amount", "note"),
      deposit: d.deposit_id,
      bank_transaction: d.transaction_id,
      from: d.account && `${d.account}, ${d.payee}`,
    })),
    trades_total: all.trades.length,
    trades: some(all.trades).map(({ id: _, ...t }) => t),
    statements: some(all.statements).map(({ id: _, ...s }) => s),
    value_over_time: a.full
      ? thin(
          all.points.filter((p) => p.date <= now),
          60,
        )
      : null,
    projection: a.months_ahead ? thin(all.points.filter((p) => p.date > now)) : null,
  };
}

export const CandidateArgs = DepositCandidates.omit({ account_id: true, limit: true }).extend({
  account: ref(),
  limit: limit(1000, 50),
});
export function candidates(db: Db, { account, ...a }: In<typeof CandidateArgs>) {
  const { total, transactions } = depositCandidates(db, {
    ...a,
    account_id: find(db, "account", account),
    limit: a.limit ?? 50,
  });
  return {
    total,
    transactions: transactions.map(({ likely, same_as, ...t }) => ({
      ...t,
      likely: likely || null,
      same_as: same_as.length ? same_as.map((d) => ({ deposit: d.deposit_id, date: d.date })) : null,
    })),
  };
}

export const TryFormulaArgs = FormulaPreview.omit({ account_id: true }).extend({
  account: optRef("Use this account's real deposits."),
  monthly_deposit: opt(z.number().positive(), "Instead of deposits, put this much in every month, starting today."),
});
export function tryFormula(db: Db, { account, monthly_deposit, ...a }: In<typeof TryFormulaArgs>) {
  if (monthly_deposit && (account != null || a.deposits)) throw new Error("give account, deposits or monthly_deposit");
  const every = Array.from({ length: a.months ?? 60 }, (_, i) => addMonths(today(), i));
  const deposits = monthly_deposit ? every.map((date) => ({ date, amount: monthly_deposit })) : a.deposits;
  const r = formulaPreview(db, { ...a, deposits, account_id: maybe(db, "account", account) });
  return { ...r, points: thin(r.points) };
}

export const LoanArgs = LoanGet.omit({ account_id: true }).extend({ account: ref() });
export function loan(db: Db, { account, ...a }: In<typeof LoanArgs>) {
  const { account_id, ...r } = loanGet(db, { ...a, account_id: find(db, "account", account) });
  return { account: nameOf(db, "accounts", account_id), ...r };
}

// ---------- reports ----------

export const ReportArgs = TableArgs.extend({ limit: opt(z.number().int().min(1), "Most rows. Defaults to 50.") });
export function table(db: Db, { limit, ...a }: In<typeof ReportArgs>) {
  const t = reportTable(db, a),
    many = t.columns.length > 1 && !a.compare;
  return {
    from: t.from,
    to: t.to,
    columns: t.columns.map((c) => (a.compare ? `${c.from} to ${c.to}` : c.from)),
    money_in: t.money_in,
    money_out: t.money_out,
    rows_total: t.rows.length,
    rows: t.rows.slice(0, limit ?? 50).map((r) => ({
      name: r.name,
      group: r.group,
      values: r.values,
      total: many ? round2(r.values.reduce((n, v) => n + v, 0)) : null,
    })),
  };
}

const builtIn = (db: Db) => reportList(db).standard;
/** Finds a report by name: the key of a built in one, or the id of a saved one. */
export function findReport(db: Db, given: string | number): string | number {
  const text = String(given).trim().toLowerCase();
  const standard = builtIn(db).find((s) => s.name.toLowerCase() === text || s.report === text);
  if (standard) return standard.report;
  const [close] = closest(
    text,
    builtIn(db).map((s) => s.name),
  );
  try {
    return find(db, "report", given);
  } catch (e) {
    throw close ? new Error(`there is no report called "${given}". Did you mean ${close}?`) : e;
  }
}

export function reports(db: Db) {
  const { dashboard, standard, reports } = reportList(db);
  const saved: Row[] = reports;
  const called = (r: string | number) =>
    standard.find((s) => s.report === r)?.name ?? saved.find((s) => s.id === r)?.name;
  return {
    dashboard: dashboard.map(called),
    built_in: standard.map((s) => pick(s, "name", "description")),
    saved: saved.map((r) => pick(r, "name", "description", "chart", "spec", "sql")),
  };
}

export const RunArgs = args({
  report: ref().describe("A saved report or a built in one."),
  from: opt(date(), "For reports that follow the period. Built in ones go back 12 months if left out."),
  to: opt(date()),
});
/** The same numbers the app draws each built in report from. */
export function run(db: Db, { report, ...period }: In<typeof RunArgs>) {
  const found = findReport(db, report);
  if (typeof found === "number") return reportRun(db, { id: found, ...period });
  switch (found) {
    case "net_worth":
      return reportNetWorth(db, period);
    case "in_and_out": {
      const { rows: _, rows_total: __, ...totals } = table(db, period);
      return totals;
    }
    case "spending_by_shop":
      return table(db, { ...period, by: "payee" });
    case "income_by_source":
      return table(db, { ...period, by: "payee", show: "in" });
    default:
      return table(db, period);
  }
}

export const SqlArgs = Query.extend({ limit: limit(5000, 200) });
export const sql = (db: Db, a: In<typeof SqlArgs>) => query(db, { ...a, limit: a.limit ?? 200 });

// ---------- history ----------

export const HistoryArgs = state.History.extend({ limit: limit(1000, 20) });
export const history = (db: Db, a: In<typeof HistoryArgs>) => ({
  changes: state.historyList(db, { ...a, limit: a.limit ?? 20 }).changes.map((c) => ({
    id: c.id,
    at: c.at,
    by: c.actor,
    what: c.summary,
    undoes: c.undoes,
    undone_by: c.undone_by,
  })),
});
