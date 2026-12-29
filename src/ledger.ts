// The parts every other file builds on: adding a transaction, saying where its money went, and account balances.
import type { Db } from "./db.ts";
import { merchantFor } from "./merchants.ts";
import { dollars, exists, show, tidy } from "./util.ts";

/** Balance in cents at the end of a day, before any market value or formula. */
export const ledgerBalance = (db: Db, account: number, on: string): number =>
  db.value(
    `SELECT CASE WHEN a.opening_date <= $on THEN a.opening_balance ELSE 0 END
     + (SELECT COALESCE(sum(amount),0) FROM transactions WHERE account_id = $id AND date <= $on)
     - (SELECT COALESCE(sum(s.amount),0) FROM splits s JOIN transactions t ON t.id = s.transaction_id WHERE s.to_account_id = $id AND t.date <= $on)
   FROM accounts a WHERE a.id = $id`,
    { id: account, on },
  );

export function insertTx(
  db: Db,
  t: {
    account_id: number;
    date: string;
    amount: number;
    raw: string;
    memo?: string | null;
    external_id?: string | null;
  },
) {
  const raw = tidy(t.raw) || "(no description)";
  const merchant = merchantFor(db, raw);
  const tx = db.insert(
    "INSERT INTO transactions(account_id, date, amount, raw, payee, merchant_id, memo, external_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
    t.account_id,
    t.date,
    t.amount,
    raw,
    merchant.name,
    merchant.id,
    t.memo,
    t.external_id,
  );
  db.run("INSERT INTO splits(transaction_id, amount) VALUES(?, ?)", tx, t.amount);
  return tx;
}

/** Puts an unsplit, unlinked transaction in one category and marks it reviewed. */
export function setCategory(db: Db, tx: number, category: number, source: string) {
  const t = db.get(
    "SELECT transfer_id, (SELECT count(*) FROM splits WHERE transaction_id = t.id) AS parts FROM transactions t WHERE id = ?",
    tx,
  );
  if (!t) throw new Error(`there is no transaction with id ${tx}`);
  if (t.transfer_id) throw new Error(`transaction ${tx} is linked as a transfer. Unlink it first`);
  if (t.parts > 1) throw new Error(`transaction ${tx} is split. Change the split instead`);
  db.run("UPDATE splits SET category_id = ?, to_account_id = NULL WHERE transaction_id = ?", category, tx);
  markReviewed(db, tx, source);
}
export const markReviewed = (db: Db, tx: number, source: string) =>
  db.run(
    `UPDATE transactions SET reviewed = 1, source = ?, suggested_category_id = NULL,
     suggestion_confidence = NULL, suggestion_reason = NULL WHERE id = ?`,
    source,
    tx,
  );

export interface Part {
  amount: number;
  category_id?: number | null;
  to_account_id?: number | null;
  memo?: string | null;
}
export function replaceSplits(db: Db, tx: number, parts: Part[], source: string) {
  const t = db.get("SELECT amount, account_id, transfer_id FROM transactions WHERE id = ?", tx);
  if (!t) throw new Error(`there is no transaction with id ${tx}`);
  if (t.transfer_id) throw new Error("this is linked as a transfer. Unlink it first");
  const sum = parts.reduce((n, p) => n + p.amount, 0);
  if (!parts.length || sum !== t.amount)
    throw new Error(`the parts add up to ${show(sum)} but the transaction is ${show(t.amount)}`);
  db.run("DELETE FROM splits WHERE transaction_id = ?", tx);
  for (const p of parts) {
    if (p.category_id && p.to_account_id) throw new Error("a part goes to a category or an account, not both");
    if (p.category_id) exists(db, "categories", p.category_id);
    if (p.to_account_id) exists(db, "accounts", p.to_account_id);
    if (p.to_account_id === t.account_id) throw new Error("money can't be moved into the account it came from");
    db.run(
      "INSERT INTO splits(transaction_id, amount, category_id, to_account_id, memo) VALUES(?, ?, ?, ?, ?)",
      tx,
      p.amount,
      p.category_id,
      p.to_account_id,
      p.memo,
    );
  }
  markReviewed(db, tx, source);
}

const TX = `t.id, t.date, t.amount, t.payee, t.raw AS description, t.account_id, a.name AS account, t.reviewed, t.memo, t.source,
  t.merchant_id, t.bill_id, b.name AS bill, t.transfer_id,
  (SELECT a2.name FROM transactions t2 JOIN accounts a2 ON a2.id = t2.account_id WHERE t.transfer_id IS NOT NULL AND t2.transfer_id = t.transfer_id AND t2.id <> t.id) AS transfer_account,
  t.suggested_category_id, sc.name AS suggested, t.suggestion_confidence, t.suggestion_reason,
  (SELECT json_group_array(json_object('amount', s.amount / 100.0, 'category_id', s.category_id, 'category', c.name, 'to_account_id', s.to_account_id, 'to_account', ta.name, 'memo', s.memo))
    FROM splits s LEFT JOIN categories c ON c.id = s.category_id LEFT JOIN accounts ta ON ta.id = s.to_account_id WHERE s.transaction_id = t.id) AS splits
  FROM transactions t JOIN accounts a ON a.id = t.account_id LEFT JOIN bills b ON b.id = t.bill_id LEFT JOIN categories sc ON sc.id = t.suggested_category_id`;

/** Transactions as the app and agents see them. Empty fields are left out to keep agent responses small. */
export const readTxs = (db: Db, rest: string, ...params: unknown[]) =>
  db.all(`SELECT ${TX} ${rest}`, ...params).map(
    (r) =>
      Object.fromEntries(
        Object.entries({
          ...r,
          amount: dollars(r.amount),
          reviewed: !!r.reviewed,
          splits: JSON.parse(r.splits),
        }).filter(([, v]) => v !== null),
      ) as Record<string, any>,
  );

// ---------- transfers ----------

export function link(db: Db, a: number, b: number, source: string) {
  const [x, y] = [a, b].map((t) => {
    const r = db.get("SELECT id, account_id, amount, transfer_id FROM transactions WHERE id = ?", t);
    if (!r) throw new Error(`there is no transaction with id ${t}`);
    return r;
  });
  if (x.account_id === y.account_id) throw new Error("both sides are in the same account");
  if (x.transfer_id || y.transfer_id) throw new Error("one of these is already linked as a transfer");
  if (Math.sign(x.amount) === Math.sign(y.amount))
    throw new Error("a transfer needs money leaving one account and arriving in the other");
  for (const t of [x, y]) {
    db.run("DELETE FROM splits WHERE transaction_id = ?", t.id);
    db.run("INSERT INTO splits(transaction_id, amount) VALUES(?, ?)", t.id, t.amount);
    db.run("UPDATE transactions SET transfer_id = ?, bill_id = NULL WHERE id = ?", Math.min(a, b), t.id);
    markReviewed(db, t.id, source);
  }
}
/** Sends both sides back to the inbox. Returns how many there were. */
export function unlink(db: Db, tx: number) {
  const link = db.value("SELECT transfer_id FROM transactions WHERE id = ?", tx);
  return link
    ? db.run("UPDATE transactions SET transfer_id = NULL, reviewed = 0, source = NULL WHERE transfer_id = ?", link)
    : 0;
}
