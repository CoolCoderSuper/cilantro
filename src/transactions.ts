// Adding, editing, filing and linking transactions.
import { z } from "zod";
import { processNew, refreshSuggestions } from "./categorize.ts";
import type { Db } from "./db.ts";
import { insertTx, link, replaceSplits, setCategory, unlink } from "./ledger.ts";
import { type Ids, type In, args, cents, count, date, exists, filled, id, nameOf, opt, show, tidy } from "./util.ts";

export const TransactionAdd = args({
  account_id: id(),
  date: date(),
  amount: z.number().describe("Dollars. Money out is negative, money in is positive."),
  payee: z.string(),
  category_id: opt(id()),
  memo: opt(z.string()),
});
export function transactionAdd(db: Db, a: In<typeof TransactionAdd>) {
  exists(db, "accounts", a.account_id);
  const payee = tidy(a.payee),
    amount = cents(a.amount);
  const tx = insertTx(db, { ...a, amount, raw: payee });
  if (payee) db.run("UPDATE transactions SET payee = ? WHERE id = ?", payee, tx);
  if (a.category_id) {
    exists(db, "categories", a.category_id);
    setCategory(db, tx, a.category_id, "you");
  } else processNew(db, [tx]);
  return { summary: `Added ${payee} for ${show(amount)}`, id: tx };
}

export const TransactionUpdate = args({
  id: id(),
  date: opt(date()),
  amount: opt(z.number()),
  payee: opt(z.string()),
  memo: opt(z.string()),
  category_id: opt(id()),
  rename_merchant: opt(
    z.boolean(),
    "Also use this payee name for every past and future transaction from the same merchant.",
  ),
});
export function transactionUpdate(db: Db, a: In<typeof TransactionUpdate>) {
  exists(db, "transactions", a.id);
  if (a.amount != null) {
    if (db.value("SELECT count(*) FROM splits WHERE transaction_id = ?", a.id) > 1)
      throw new Error("this transaction is split. Change the split amounts instead");
    db.run("UPDATE transactions SET amount = ? WHERE id = ?", cents(a.amount), a.id);
    db.run("UPDATE splits SET amount = ? WHERE transaction_id = ?", cents(a.amount), a.id);
  }
  const payee = filled(a.payee);
  db.run(
    "UPDATE transactions SET date = COALESCE($date, date), payee = COALESCE($payee, payee), memo = COALESCE($memo, memo) WHERE id = $id",
    { id: a.id, date: a.date, payee, memo: a.memo },
  );
  if (a.rename_merchant && payee) {
    const m = db.value("SELECT merchant_id FROM transactions WHERE id = ?", a.id);
    db.run("UPDATE merchants SET name = ? WHERE id = ?", payee, m);
    db.run("UPDATE transactions SET payee = ? WHERE merchant_id = ?", payee, m);
  }
  if (a.category_id) categorize(db, { transaction_ids: [a.id], category_id: a.category_id });
  return { summary: `Edited ${db.value("SELECT payee FROM transactions WHERE id = ?", a.id)}`, id: a.id };
}

export function transactionDelete(db: Db, a: In<typeof Ids>) {
  for (const t of a.transaction_ids) {
    exists(db, "transactions", t);
    unlink(db, t);
    db.run("DELETE FROM transactions WHERE id = ?", t);
  }
  return { summary: `Deleted ${count(a.transaction_ids.length, "transaction")}` };
}

export const Categorize = args({ transaction_ids: z.array(id()), category_id: id() });
export function categorize(db: Db, a: In<typeof Categorize>) {
  const name = nameOf(db, "categories", a.category_id);
  for (const t of a.transaction_ids) setCategory(db, t, a.category_id, "you");
  // One decision should help the rest of the inbox straight away.
  refreshSuggestions(db, a.transaction_ids);
  return { summary: `Put ${count(a.transaction_ids.length, "transaction")} in ${name}` };
}

export const TransactionSplit = args({
  transaction_id: id(),
  parts: z
    .array(
      args({
        amount: z.number().describe("Dollars, same sign convention as the transaction."),
        category_id: opt(id(), "Give a category or an account, not both."),
        to_account_id: opt(id(), "Moves this part into another account, such as the principal part of a loan payment."),
        memo: opt(z.string()),
      }),
    )
    .describe("Must add up to the transaction amount exactly."),
});
export function transactionSplit(db: Db, a: In<typeof TransactionSplit>) {
  replaceSplits(
    db,
    a.transaction_id,
    a.parts.map((p) => ({ ...p, amount: cents(p.amount) })),
    "you",
  );
  return { summary: `Split a transaction ${a.parts.length} ways`, id: a.transaction_id };
}

export const TransferLink = args({
  transaction_ids: z.array(id()).length(2).describe("The two sides, in either order."),
});
export function transferLink(db: Db, a: In<typeof TransferLink>) {
  link(db, a.transaction_ids[0], a.transaction_ids[1], "you");
  return { summary: "Linked a transfer between accounts" };
}
export const TransactionId = args({ transaction_id: id() });
export function transferUnlink(db: Db, a: In<typeof TransactionId>) {
  exists(db, "transactions", a.transaction_id);
  if (!unlink(db, a.transaction_id)) throw new Error("this transaction isn't linked as a transfer");
  return { summary: "Unlinked a transfer" };
}
