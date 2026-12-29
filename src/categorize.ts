// Deciding where new transactions belong.
//
// They go through your rules, transfer matching, what you chose before, then built-in
// keywords. Only the first three can file something without asking.
import { z } from "zod";
import { matchNew } from "./bills.ts";
import type { Db } from "./db.ts";
import { link, readTxs, replaceSplits, setCategory } from "./ledger.ts";
import { isLoan, splitPayment } from "./loans.ts";
import { keyword, ruleText, unwrap } from "./merchants.ts";
import {
  type Id,
  type Ids,
  type In,
  args,
  count,
  daysBetween,
  exists,
  id,
  maybeCents,
  maybeDollars,
  nameOf,
  opt,
} from "./util.ts";
import { TRANSFER_WORDS } from "./words.ts";

/** Your most common choice for this merchant, its share of recent choices, and how many. */
const memory = (db: Db, merchant: number, outflow: boolean) =>
  db.get(
    `WITH recent AS (
     SELECT s.category_id AS cat, t.date, t.id FROM transactions t JOIN splits s ON s.transaction_id = t.id
     WHERE t.merchant_id = ? AND (t.amount < 0) = ? AND t.reviewed = 1 AND t.source = 'you'
       AND s.category_id IS NOT NULL AND (SELECT count(*) FROM splits x WHERE x.transaction_id = t.id) = 1
     ORDER BY t.date DESC, t.id DESC LIMIT 12)
   SELECT cat, count(*) * 1.0 / (SELECT count(*) FROM recent) AS share, count(*) AS n FROM recent
   GROUP BY cat ORDER BY count(*) DESC, max(date) DESC LIMIT 1`,
    merchant,
    outflow,
  ) as { cat: number; share: number; n: number } | undefined;
const chosen = (n: number) => `You picked this ${count(n, "time")} before`;
/** Three picks that agree are enough to stop asking. */
const settled = (m: { share: number; n: number }) => m.n >= 3 && m.share >= 0.9;
const sureness = (m: { share: number; n: number }) => Math.round(m.share * (m.n / (m.n + 1)) * 100) / 100;

const suggest = (db: Db, tx: number, category: number, confidence: number, reason: string) =>
  db.run(
    "UPDATE transactions SET suggested_category_id = ?, suggestion_confidence = ?, suggestion_reason = ? WHERE id = ?",
    category,
    confidence,
    reason,
    tx,
  );

/** Files or suggests for freshly added transactions. Returns how many were filed without asking. */
export function processNew(db: Db, ids: number[]): number {
  const rules = loadRules(db);
  let filed = 0;
  for (const tx of ids) {
    const t = db.get("SELECT raw, amount, merchant_id FROM transactions WHERE id = ? AND reviewed = 0", tx);
    // An earlier transaction in this batch may already have claimed it as a transfer.
    if (!t) continue;
    if (linkByNumber(db, tx) || applyRules(db, tx, rules) || autoTransfer(db, tx)) {
      filed++;
      continue;
    }
    const m = memory(db, t.merchant_id, t.amount < 0);
    if (m && settled(m)) {
      setCategory(db, tx, m.cat, "history");
      filed++;
      continue;
    }
    if (m) {
      suggest(db, tx, m.cat, sureness(m), chosen(m.n));
      continue;
    }
    const k = keyword(t.raw, t.amount < 0),
      cat = k && db.value("SELECT id FROM categories WHERE name = ?", k.category);
    if (cat) suggest(db, tx, cat, 0.6, `Description mentions ${k.word.trim()}`);
  }
  matchNew(db, ids);
  return filed;
}

/** Suggests again for unreviewed transactions that share a merchant with these. */
export function refreshSuggestions(db: Db, ids: number[]) {
  const seen = new Set<string>();
  for (const tx of ids) {
    const t = db.get("SELECT merchant_id, amount FROM transactions WHERE id = ?", tx)!,
      out = t.amount < 0;
    if (!t.merchant_id || seen.has(`${t.merchant_id}${out}`)) continue;
    seen.add(`${t.merchant_id}${out}`);
    const m = memory(db, t.merchant_id, out);
    if (m)
      db.run(
        `UPDATE transactions SET suggested_category_id = ?, suggestion_confidence = ?, suggestion_reason = ?
       WHERE merchant_id = ? AND (amount < 0) = ? AND reviewed = 0`,
        m.cat,
        sureness(m),
        chosen(m.n),
        t.merchant_id,
        out,
      );
  }
}

// ---------- transfers ----------

const pairs = (db: Db, tx: number): number[] =>
  db
    .all(
      `SELECT o.id FROM transactions t JOIN accounts ta ON ta.id = t.account_id
   JOIN transactions o ON o.amount = -t.amount AND o.account_id <> t.account_id
     AND o.date BETWEEN date(t.date, '-5 days') AND date(t.date, '+5 days')
   JOIN accounts oa ON oa.id = o.account_id AND oa.currency = ta.currency
   WHERE t.id = ? AND t.amount <> 0 AND o.transfer_id IS NULL AND o.reviewed = 0 AND t.transfer_id IS NULL
   ORDER BY abs(julianday(o.date) - julianday(t.date))`,
      tx,
    )
    .map((r) => r.id);

/** Links only when each side has exactly one possible partner and the bank text says so. */
function autoTransfer(db: Db, tx: number): boolean {
  const [other, ...more] = pairs(db, tx);
  if (!other || more.length || pairs(db, other).length !== 1) return false;
  const text: string = db.value(
    "SELECT group_concat(upper(raw), ' | ') FROM transactions WHERE id IN (?, ?)",
    tx,
    other,
  );
  if (!TRANSFER_WORDS.some((w) => text.includes(w))) return false;
  link(db, tx, other, "transfer");
  return true;
}

export function transferCandidates(db: Db) {
  const used = new Set<number>(),
    candidates = [];
  for (const { id } of db.all(
    "SELECT id FROM transactions WHERE reviewed = 0 AND transfer_id IS NULL AND amount < 0 ORDER BY date DESC LIMIT 2000",
  )) {
    const other = pairs(db, id).find((o) => !used.has(o));
    if (!other) continue;
    used.add(other);
    const [from, to] = [id, other].map((t) => readTxs(db, "WHERE t.id = ?", t)[0]);
    if (candidates.push({ from, to }) === 50) break;
  }
  return { candidates };
}

/** Unfiled bank transactions that name this account's number, each paired with a deposit of the same size a few days apart. */
export function byNumber<T extends { date: string; amount: number }>(
  db: Db,
  account: number,
  number: string,
  deposits: T[],
  only?: number,
): { bank: number; deposit: T }[] {
  const left = [...deposits];
  return db
    .all(
      `SELECT t.id, t.date, t.amount FROM transactions t JOIN accounts a ON a.id = t.account_id JOIN accounts b ON b.id = $account AND b.currency = a.currency
     WHERE t.account_id <> $account AND t.reviewed = 0 AND t.transfer_id IS NULL AND t.amount <> 0 AND instr(replace(t.raw, '-', ''), $number) AND ($only IS NULL OR t.id = $only) ORDER BY t.date, t.id`,
      { account, number, only },
    )
    .flatMap((t) => {
      const near = left
        .filter((d) => d.amount === -t.amount && Math.abs(daysBetween(t.date, d.date)) <= 5)
        .sort((x, y) => Math.abs(daysBetween(t.date, x.date)) - Math.abs(daysBetween(t.date, y.date)))[0];
      if (!near) return [];
      left.splice(left.indexOf(near), 1);
      return [{ bank: t.id as number, deposit: near }];
    });
}
/** Money put into an account that no bank transaction explains yet. */
export const loose = (db: Db, account: number) =>
  db.all(
    "SELECT id, date, amount FROM transactions WHERE account_id = ? AND transfer_id IS NULL ORDER BY date, id",
    account,
  ) as { id: number; date: string; amount: number }[];

function linkByNumber(db: Db, tx: number): boolean {
  for (const a of db.all(
    "SELECT a.id, a.number FROM accounts a JOIN transactions t ON t.id = ? WHERE instr(replace(t.raw, '-', ''), a.number)",
    tx,
  )) {
    const [pair] = byNumber(db, a.id, a.number, loose(db, a.id), tx);
    if (pair) {
      link(db, tx, pair.deposit.id, "transfer");
      return true;
    }
  }
  return false;
}

// ---------- rules ----------

const loadRules = (db: Db) =>
  db.all("SELECT *, upper(contains) AS text FROM rules ORDER BY priority, length(contains) DESC, id");

/** `t.raw` has to be in capitals. */
function fits(r: Record<string, any>, t: Record<string, any>) {
  const size = Math.abs(t.amount);
  return (
    (t.raw.includes(r.text) || unwrap(t.raw).includes(r.text)) &&
    (!r.account_id || r.account_id === t.account_id) &&
    r.to_account_id !== t.account_id &&
    size >= (r.amount_min ?? 0) &&
    size <= (r.amount_max ?? Infinity)
  );
}

/** True if a rule filed the transaction. A rule that only renames doesn't count. */
function applyRules(db: Db, tx: number, rules: Record<string, any>[]): boolean {
  if (!rules.length) return false;
  const t = db.get("SELECT upper(raw) AS raw, amount, account_id FROM transactions WHERE id = ?", tx)!;
  for (const r of rules) {
    if (!fits(r, t)) continue;
    if (r.payee) db.run("UPDATE transactions SET payee = ? WHERE id = ?", r.payee, tx);
    if (r.category_id) setCategory(db, tx, r.category_id, "rule");
    else if (r.to_account_id && t.amount < 0 && isLoan(db, r.to_account_id))
      splitPayment(db, tx, r.to_account_id, "rule");
    else if (r.to_account_id) replaceSplits(db, tx, [{ amount: t.amount, to_account_id: r.to_account_id }], "rule");
    else continue;
    return true;
  }
  return false;
}

/** What Cilantro does from your past choices. Worked out each time, so it always matches what an import would do. */
function learned(db: Db) {
  const rules = loadRules(db).filter(
    (r) => (r.category_id || r.to_account_id) && !r.account_id && r.amount_min === null && r.amount_max === null,
  );
  return db
    .all(
      `SELECT t.merchant_id, m.name AS merchant, t.amount < 0 AS out, t.amount, t.account_id, upper(t.raw) AS raw, max(t.date) FROM transactions t JOIN merchants m ON m.id = t.merchant_id
     WHERE t.reviewed = 1 AND t.source = 'you' GROUP BY t.merchant_id, t.amount < 0 ORDER BY m.name COLLATE NOCASE`,
    )
    .flatMap((t) => {
      const m = memory(db, t.merchant_id, !!t.out);
      // A rule goes first, so it already decides this shop.
      if (!m || rules.some((r) => fits(r, t))) return [];
      return [
        {
          merchant_id: t.merchant_id,
          merchant: t.merchant,
          money_in: !t.out,
          category_id: m.cat,
          category: nameOf(db, "categories", m.cat),
          automatic: settled(m),
          contains: ruleText(t.raw),
        },
      ];
    })
    .sort((a, b) => Number(b.automatic) - Number(a.automatic));
}

export const ruleList = (db: Db) => ({
  rules: db
    .all(
      `SELECT r.*, a.name AS account, c.name AS category, t.name AS to_account
     FROM rules r LEFT JOIN accounts a ON a.id = r.account_id LEFT JOIN categories c ON c.id = r.category_id
     LEFT JOIN accounts t ON t.id = r.to_account_id ORDER BY r.priority, r.contains`,
    )
    .map((r) => ({ ...r, amount_min: maybeDollars(r.amount_min), amount_max: maybeDollars(r.amount_max) })),
  learned: learned(db),
});

export const RuleSave = args({
  id: opt(id(), "Leave out to create a new rule. Saving replaces the whole rule."),
  contains: z.string().describe("Text to look for in the bank description. Capitals don't matter."),
  account_id: opt(id(), "Only match this account."),
  amount_min: opt(z.number(), "Smallest size in dollars, ignoring sign."),
  amount_max: opt(z.number(), "Largest size in dollars, ignoring sign."),
  category_id: opt(id()),
  to_account_id: opt(
    id(),
    "Treat it as money moved to this account. For a loan account, interest and principal are split automatically.",
  ),
  payee: opt(z.string(), "Cleaner name to show."),
  priority: opt(z.number().int(), "Lower runs first. Defaults to 100."),
  apply_now: opt(z.boolean(), "Also apply to everything waiting in the inbox. Defaults to true."),
});
export function ruleSave(db: Db, a: In<typeof RuleSave>) {
  const contains = a.contains.trim();
  if (contains.length < 2) throw new Error("a rule needs at least two letters to look for");
  if (a.category_id && a.to_account_id) throw new Error("a rule sends money to a category or an account, not both");
  if (!a.category_id && !a.to_account_id && !a.payee)
    throw new Error("the rule doesn't do anything yet. Give it a category, an account or a payee");
  for (const [table, x] of [
    ["rules", a.id],
    ["categories", a.category_id],
    ["accounts", a.to_account_id],
    ["accounts", a.account_id],
  ] as const)
    if (x) exists(db, table, x);
  const inserted = db.insert(
    `INSERT INTO rules(id, contains, account_id, amount_min, amount_max, category_id, to_account_id, payee, priority) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET contains = excluded.contains, account_id = excluded.account_id, amount_min = excluded.amount_min, amount_max = excluded.amount_max,
       category_id = excluded.category_id, to_account_id = excluded.to_account_id, payee = excluded.payee, priority = excluded.priority`,
    a.id,
    contains,
    a.account_id,
    maybeCents(a.amount_min),
    maybeCents(a.amount_max),
    a.category_id,
    a.to_account_id,
    a.payee,
    a.priority ?? 100,
  );
  const rule = a.id ?? inserted;
  let filed = 0;
  if (a.apply_now ?? true) {
    const rules = loadRules(db).filter((r) => r.id === rule);
    for (const t of db.all("SELECT id FROM transactions WHERE reviewed = 0"))
      filed += Number(applyRules(db, t.id, rules));
  }
  return { summary: `Saved a rule for "${contains}" and filed ${count(filed, "transaction")}`, id: rule, filed };
}

export function ruleDelete(db: Db, a: In<typeof Id>) {
  exists(db, "rules", a.id);
  db.run("DELETE FROM rules WHERE id = ?", a.id);
  return { summary: "Deleted a rule" };
}

// ---------- inbox ----------

export const InboxList = args({
  limit: opt(z.number().int().min(1), "Most groups to return. Defaults to 50."),
  each: opt(
    z.number().int().min(1),
    "Most transactions to describe in each group. Defaults to 25. transaction_ids always has them all.",
  ),
});
export function inboxList(db: Db, a: In<typeof InboxList>) {
  const rows = readTxs(db, "WHERE t.reviewed = 0 ORDER BY t.date DESC, t.id DESC");
  // Biggest groups first, because each decision there clears the most.
  const groups = [...Map.groupBy(rows, (r) => `${r.merchant_id}${r.amount < 0}`).values()].sort(
    (x, y) => y.length - x.length,
  );
  return {
    waiting: rows.length,
    groups_total: groups.length,
    groups: groups.slice(0, a.limit ?? 50).map((g) => {
      const [first] = g,
        m = db.get("SELECT name, never_bill FROM merchants WHERE id = ?", first.merchant_id);
      return {
        merchant: m?.name ?? first.payee,
        merchant_id: first.merchant_id ?? null,
        never_bill: !!m?.never_bill,
        count: g.length,
        sum: Math.round(g.reduce((n, r) => n + r.amount * 100, 0)) / 100,
        suggested_category_id: first.suggested_category_id ?? null,
        suggested: first.suggested ?? null,
        confidence: first.suggestion_confidence ?? null,
        reason: first.suggestion_reason ?? null,
        transaction_ids: g.map((r) => r.id),
        transactions: g.slice(0, a.each ?? 25),
      };
    }),
  };
}

export function inboxAccept(db: Db, a: In<typeof Ids>) {
  for (const tx of a.transaction_ids) {
    exists(db, "transactions", tx);
    const cat = db.value("SELECT suggested_category_id FROM transactions WHERE id = ?", tx);
    if (!cat) throw new Error(`transaction ${tx} has no suggestion to accept`);
    setCategory(db, tx, cat, "you");
  }
  return { summary: `Accepted suggestions for ${count(a.transaction_ids.length, "transaction")}` };
}

export const SuggestionSet = args({
  suggestions: z.array(
    args({
      transaction_ids: z.array(id()),
      category_id: id(),
      confidence: z.number().min(0).max(1).describe("From 0 to 1."),
      reason: z.string().describe("One short sentence the user will see."),
    }),
  ),
});
export function suggestionSet(db: Db, a: In<typeof SuggestionSet>) {
  let n = 0;
  for (const s of a.suggestions) {
    exists(db, "categories", s.category_id);
    for (const tx of s.transaction_ids) {
      exists(db, "transactions", tx);
      if (db.value("SELECT reviewed FROM transactions WHERE id = ?", tx)) continue;
      suggest(db, tx, s.category_id, s.confidence, s.reason.trim());
      n++;
    }
  }
  return { summary: `Suggested categories for ${count(n, "transaction")}` };
}
