// Accounts, exchange rates, and what each account is worth.
import { z } from "zod";
import type { Db } from "./db.ts";
import { formulaValue } from "./growth.ts";
import { type Book, book, priced } from "./holdings.ts";
import { ledgerBalance } from "./ledger.ts";
import {
  type Id,
  type In,
  args,
  count,
  date,
  dollars,
  exists,
  filled,
  id,
  maybeCents,
  nameOf,
  opt,
  today,
} from "./util.ts";

export const AccountSave = args({
  id: opt(id(), "Leave out to create a new account."),
  name: opt(z.string()),
  kind: opt(z.enum(["chequing", "savings", "credit", "cash", "investment", "loan", "asset"])),
  institution: opt(z.string()),
  currency: opt(z.string(), "Three letter code. Defaults to CAD."),
  opening_balance: opt(z.number(), "Balance in dollars before the first transaction. Money you owe is negative."),
  opening_date: opt(date(), "Date of the opening balance. Defaults to today."),
  closed: opt(z.boolean()),
});
export function accountSave(db: Db, a: In<typeof AccountSave>) {
  const currency = a.currency?.trim().toUpperCase();
  if (currency && !/^[A-Z]{3}$/.test(currency))
    throw new Error("currency should be a three letter code like CAD or USD");
  const name = filled(a.name);
  let account = a.id;
  if (account) exists(db, "accounts", account);
  else {
    if (!name) throw new Error("a new account needs a name");
    if (!a.kind) throw new Error("a new account needs a kind");
    account = db.insert(
      "INSERT INTO accounts(name, kind, opening_date) VALUES(?, ?, ?)",
      name,
      a.kind,
      a.opening_date ?? today(),
    );
  }
  db.run(
    `UPDATE accounts SET name = COALESCE($name, name), kind = COALESCE($kind, kind), institution = COALESCE($institution, institution),
       currency = COALESCE($currency, currency), opening_balance = COALESCE($opening, opening_balance), opening_date = COALESCE($date, opening_date),
       closed = COALESCE($closed, closed) WHERE id = $id`,
    {
      id: account,
      name,
      kind: a.kind,
      institution: a.institution,
      currency,
      opening: maybeCents(a.opening_balance),
      date: a.opening_date,
      closed: a.closed,
    },
  );
  return { summary: `${a.id ? "Updated" : "Added"} account ${nameOf(db, "accounts", account)}`, id: account };
}

export function accountDelete(db: Db, a: In<typeof Id>) {
  const name = nameOf(db, "accounts", a.id);
  const n = db.value(
    "SELECT (SELECT count(*) FROM transactions WHERE account_id = $id) + (SELECT count(*) FROM splits WHERE to_account_id = $id)",
    { id: a.id },
  );
  if (n) throw new Error(`this account has ${count(n, "transaction")}. Mark it closed instead, or delete them first`);
  for (const t of ["valuations", "formulas", "loans", "holdings", "trades"])
    db.run(`DELETE FROM ${t} WHERE account_id = ?`, a.id);
  db.run("DELETE FROM accounts WHERE id = ?", a.id);
  return { summary: `Deleted account ${name}` };
}

/** What the account is worth: its formula, or its shares at that day's prices, or the latest statement plus later deposits, or the ledger.
 *  Pass the book when asking about many days. */
export function worth(db: Db, account: number, kind: string, on: string, shares?: Book | null): number {
  if (kind === "investment" || kind === "asset") {
    const grown = formulaValue(db, account, on);
    if (grown !== null) return grown;
    const last = db.get(
      "SELECT date, value FROM valuations WHERE account_id = ? AND date <= ? ORDER BY date DESC LIMIT 1",
      account,
      on,
    );
    const now = priced(shares === undefined ? book(db, account) : shares, on, last?.date);
    if (now) return now.total;
    if (last) return last.value + ledgerBalance(db, account, on) - ledgerBalance(db, account, last.date);
  }
  return ledgerBalance(db, account, on);
}

export function accountList(db: Db) {
  const now = today();
  const accounts = db.all(
    `SELECT a.*, (SELECT count(*) FROM transactions t WHERE t.account_id = a.id) AS transactions,
       (SELECT max(date) FROM transactions t WHERE t.account_id = a.id) AS last_transaction,
       EXISTS(SELECT 1 FROM formulas f WHERE f.account_id = a.id) AS has_formula, EXISTS(SELECT 1 FROM loans l WHERE l.account_id = a.id) AS has_loan,
       CASE WHEN a.currency = 'CAD' THEN 1.0 ELSE (SELECT cad FROM fx_rates f WHERE f.currency = a.currency) END AS to_cad
     FROM accounts a ORDER BY a.closed, CASE a.kind WHEN 'chequing' THEN 0 WHEN 'savings' THEN 1 WHEN 'cash' THEN 2
       WHEN 'credit' THEN 3 WHEN 'investment' THEN 4 WHEN 'asset' THEN 5 ELSE 6 END, a.name`,
  );
  // to_cad is null for a foreign account with no rate set, so totals must leave it out. The bank's number stays private.
  return {
    accounts: accounts.map(({ number: _, ...a }) => ({
      ...a,
      balance: dollars(worth(db, a.id, a.kind, now)),
      opening_balance: dollars(a.opening_balance),
      closed: !!a.closed,
      has_formula: !!a.has_formula,
      has_loan: !!a.has_loan,
    })),
  };
}

export const FxSet = args({
  currency: z.string().describe("Three letter code, such as USD."),
  cad: z.number().positive().describe("What one unit is worth in Canadian dollars."),
});
export function fxSet(db: Db, a: In<typeof FxSet>) {
  const code = a.currency.toUpperCase();
  db.run(
    "INSERT INTO fx_rates(currency, cad) VALUES(?, ?) ON CONFLICT(currency) DO UPDATE SET cad = excluded.cad",
    code,
    a.cad,
  );
  return { summary: `Set 1 ${code} to ${a.cad} CAD` };
}
