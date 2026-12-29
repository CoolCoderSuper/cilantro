// Finding transactions: one function for each kind of filter, then the sort and the total.
import { z } from "zod";
import type { Db } from "./db.ts";
import { readTxs } from "./ledger.ts";
import { type In, args, cents, date, dollars, filled, id, maybeCents, opt } from "./util.ts";

/** Stand in for a category when filtering, since these transactions don't have one. */
const NO_CATEGORY = 0;
const MOVED = -1;

export const TransactionSearch = args({
  ids: opt(z.array(id()), "Only these transactions."),
  text: opt(z.string(), "Matches payee, bank description, memo or amount."),
  payee: opt(
    args({ how: z.enum(["contains", "excludes", "is", "starts"]), text: z.string() }),
    "Looks at the payee alone. Capitals don't matter.",
  ),
  accounts: opt(
    args({
      ids: z.array(id()).describe("In any of these accounts, or moved into them from another one."),
      exact: opt(z.boolean(), "Leave out money moved in from another account."),
      not: opt(z.boolean(), "Leave these out instead."),
    }),
  ),
  categories: opt(
    args({
      ids: z
        .array(z.number().int())
        .describe(
          "A group includes everything inside it. 0 means no category yet, and -1 means money moved between accounts.",
        ),
      exact: opt(z.boolean(), "Don't include the categories inside a group."),
      not: opt(z.boolean(), "Leave these out instead."),
    }),
  ),
  merchant_id: opt(id()),
  bill_id: opt(id()),
  direction: opt(z.enum(["in", "out"])),
  min: opt(z.number(), "Smallest size in dollars, ignoring sign."),
  max: opt(z.number(), "Largest size in dollars, ignoring sign."),
  from: opt(date()),
  to: opt(date()),
  reviewed: opt(z.boolean()),
  sort: opt(
    z.enum(["date", "payee", "category", "account", "amount"]),
    "Defaults to date. Amount goes by size, ignoring sign.",
  ),
  descending: opt(z.boolean(), "Defaults to true."),
  limit: opt(z.number().int().min(1).max(1000), "Defaults to 100, at most 1000."),
  offset: opt(z.number().int().min(0)),
});
type Search = In<typeof TransactionSearch>;

export function transactionSearch(db: Db, a: Search) {
  const conditions = conditionsFor(a);
  const where = conditions.map((c) => c.sql).join(" AND ") || "1";
  const params = Object.assign({}, ...conditions.map((c) => c.params));
  const totals = db.get(
    `SELECT count(*) AS total, round(COALESCE(sum(${amountFor(a)}${rateFor(db, a)}), 0)) AS sum FROM transactions t WHERE ${where}`,
    params,
  )!;
  const page = `ORDER BY ${orderFor(a)} LIMIT ${a.limit ?? 100} OFFSET ${a.offset ?? 0}`;
  return {
    total: totals.total,
    sum: dollars(totals.sum),
    transactions: readTxs(db, `WHERE ${where} ${page}`, params),
  };
}

// ---------- filters ----------

/** Some SQL about the transaction `t`, and the values it needs. */
interface Condition {
  sql: string;
  params?: Record<string, unknown>;
}

/** A condition that only applies when its value was given. */
const when = (value: unknown, name: string, sql: string): Condition[] =>
  value == null ? [] : [{ sql, params: { [name]: value } }];
const inList = (column: string, name: string) => `${column} IN (SELECT value FROM json_each($${name}))`;
const unless = (not: boolean | null | undefined, sql: string) => (not ? `NOT (${sql})` : `(${sql})`);
/** So a % or _ that someone typed is looked for as itself. */
const escaped = (text: string) => text.replace(/[\\%_]/g, "\\$&");

const conditionsFor = (a: Search): Condition[] => [
  ...when(a.ids && JSON.stringify(a.ids), "ids", inList("t.id", "ids")),
  ...textCondition(a.text),
  ...payeeCondition(a.payee),
  ...accountCondition(a.accounts),
  ...categoryCondition(a.categories),
  ...when(a.merchant_id, "merchant", "t.merchant_id = $merchant"),
  ...when(a.bill_id, "bill", "t.bill_id = $bill"),
  ...(a.direction ? [{ sql: a.direction === "in" ? "t.amount > 0" : "t.amount < 0" }] : []),
  ...when(maybeCents(a.min), "min", "abs(t.amount) >= $min"),
  ...when(maybeCents(a.max), "max", "abs(t.amount) <= $max"),
  ...when(a.from, "from", "t.date >= $from"),
  ...when(a.to, "to", "t.date <= $to"),
  ...when(a.reviewed, "reviewed", "t.reviewed = $reviewed"),
];

function textCondition(typed: Search["text"]): Condition[] {
  const text = filled(typed);
  if (!text) return [];
  const matches = ["t.payee", "t.raw", "t.memo"].map((column) => `${column} LIKE $text ESCAPE '\\'`);
  // "86.20" and "$1,200" find that amount too.
  const amount = Number(text.replace(/[$,]/g, ""));
  if (Number.isFinite(amount) && amount < 1e12) matches.push(`abs(t.amount) = ${Math.abs(cents(amount))}`);
  return [{ sql: `(${matches.join(" OR ")})`, params: { text: `%${escaped(text)}%` } }];
}

function payeeCondition(payee: Search["payee"]): Condition[] {
  const text = payee && escaped(payee.text.trim());
  if (!text) return [];
  const pattern = { contains: `%${text}%`, excludes: `%${text}%`, is: text, starts: `${text}%` }[payee.how];
  return when(pattern, "payee", unless(payee.how === "excludes", "t.payee LIKE $payee ESCAPE '\\'"));
}

function accountCondition(accounts: Search["accounts"]): Condition[] {
  if (!accounts) return [];
  const own = inList("t.account_id", "accounts");
  const movedIn = `t.id IN (SELECT transaction_id FROM splits WHERE ${inList("to_account_id", "accounts")})`;
  const sql = unless(accounts.not, accounts.exact ? own : `${own} OR ${movedIn}`);
  return when(JSON.stringify(accounts.ids), "accounts", sql);
}

function categoryCondition(categories: Search["categories"]): Condition[] {
  if (!categories) return [];
  const some = `EXISTS(SELECT 1 FROM splits s WHERE s.transaction_id = t.id AND ${inCategories(categories)})`;
  return when(JSON.stringify(categories.ids), "categories", unless(categories.not, some));
}

/** Whether one split `s` of the transaction `t` is in the chosen categories. */
function inCategories({ ids, exact }: NonNullable<Search["categories"]>) {
  const chosen = inList("id", "categories") + (exact ? "" : ` OR ${inList("parent_id", "categories")}`);
  const any = [`s.category_id IS NOT NULL AND s.category_id IN (SELECT id FROM categories WHERE ${chosen})`];
  if (ids.includes(NO_CATEGORY))
    any.push("t.transfer_id IS NULL AND s.category_id IS NULL AND s.to_account_id IS NULL");
  if (ids.includes(MOVED)) any.push("t.transfer_id IS NOT NULL OR s.to_account_id IS NOT NULL");
  return `(${any.join(" OR ")})`;
}

// ---------- total and order ----------

/** What counts towards the total. A mortgage payment found by its interest category adds only the interest. */
function amountFor({ categories }: Search) {
  if (!categories || categories.not) return "t.amount";
  return `(SELECT sum(s.amount) FROM splits s WHERE s.transaction_id = t.id AND ${inCategories(categories)})`;
}

/** Totals across accounts are in CAD. Within one account they stay in its currency. */
function rateFor(db: Db, { accounts }: Search) {
  if (accounts?.ids.length === 1 && !accounts.not) return "";
  if (!db.value("SELECT EXISTS(SELECT 1 FROM accounts WHERE currency <> 'CAD')")) return "";
  return ` * COALESCE((SELECT f.cad FROM accounts x JOIN fx_rates f ON f.currency = x.currency
    WHERE x.id = t.account_id AND x.currency <> 'CAD'), 1)`;
}

const FIRST_CATEGORY = `(SELECT min(COALESCE(c.name, ta.name)) FROM splits s
  LEFT JOIN categories c ON c.id = s.category_id LEFT JOIN accounts ta ON ta.id = s.to_account_id
  WHERE s.transaction_id = t.id)`;
const SORTS = {
  date: "t.date",
  payee: "t.payee COLLATE NOCASE",
  category: `${FIRST_CATEGORY} COLLATE NOCASE`,
  account: "a.name COLLATE NOCASE",
  amount: "abs(t.amount)",
};
const orderFor = ({ sort, descending }: Search) =>
  `${SORTS[sort ?? "date"]} ${(descending ?? true) ? "DESC" : "ASC"} NULLS LAST, t.date DESC, t.id DESC`;
