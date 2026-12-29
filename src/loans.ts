// Mortgages, car loans and lines of credit.
import { z } from "zod";
import type { Db } from "./db.ts";
import { ledgerBalance, replaceSplits } from "./ledger.ts";
import {
  type In,
  advance,
  args,
  cents,
  count,
  date,
  dayOf,
  daysBetween,
  dollars,
  exists,
  id,
  nameOf,
  opt,
  show,
  today,
} from "./util.ts";

const COMPOUNDS = { annual: 1, semiannual: 2, monthly: 12, daily: 365 };
const PAYMENTS = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 };

interface Term {
  effective_from: string;
  rate_percent: number;
  payment: number;
}
export interface Loan {
  style: "amortizing" | "revolving";
  compounding: keyof typeof COMPOUNDS;
  frequency: keyof typeof PAYMENTS;
  first_payment: string;
  interest_category_id: number | null;
  terms: Term[];
}

export const isLoan = (db: Db, account: number) =>
  !!db.value("SELECT EXISTS(SELECT 1 FROM loans WHERE account_id = ?)", account);
function load(db: Db, account: number): Loan {
  const loan = db.get("SELECT * FROM loans WHERE account_id = ?", account);
  if (!loan) throw new Error("this account has no loan details yet. Set them with loan_save");
  return {
    ...loan,
    terms: db.all(
      "SELECT effective_from, rate_percent, payment FROM loan_terms WHERE loan_id = ? ORDER BY effective_from",
      loan.id,
    ),
  } as Loan;
}

const termOn = (loan: Loan, on: string) => loan.terms.findLast((t) => t.effective_from <= on) ?? loan.terms[0];

/** Interest in cents for one payment. Loans use the contract's compounding, credit lines count days. */
function interest(loan: Loan, owed: number, on: string, days: number): number {
  const rate = termOn(loan, on).rate_percent / 100,
    n = COMPOUNDS[loan.compounding];
  return Math.round(
    owed * (loan.style === "revolving" ? (rate * days) / 365 : (1 + rate / n) ** (n / PAYMENTS[loan.frequency]) - 1),
  );
}

export const LoanSave = args({
  account_id: id().describe("A loan account. Its opening balance should be what you owe, as a negative number."),
  style: opt(
    z.enum(["amortizing", "revolving"]),
    "amortizing has fixed payments that pay it off, like a mortgage or car loan. revolving charges interest on whatever is owed each day, like a line of credit.",
  ),
  compounding: opt(
    z.enum(["annual", "semiannual", "monthly", "daily"]),
    "Canadian fixed-rate mortgages are semiannual. Defaults to semiannual for amortizing loans and daily for revolving ones.",
  ),
  frequency: opt(z.enum(["weekly", "biweekly", "semimonthly", "monthly"])),
  first_payment: opt(date()),
  rate_percent: z.number().min(0).lt(100).describe("Yearly rate as a percent, such as 4.89."),
  payment: z.number().min(0).describe("Regular payment in dollars."),
  effective_from: opt(date(), "When this rate and payment start. Use a new date for a renewal or a rate change."),
  interest_category_id: opt(
    id(),
    "Defaults to Mortgage interest for amortizing loans and Interest paid for revolving ones.",
  ),
});
export function loanSave(db: Db, a: In<typeof LoanSave>) {
  exists(db, "accounts", a.account_id);
  const account = db.get("SELECT name, kind, opening_date FROM accounts WHERE id = ?", a.account_id)!;
  if (account.kind !== "loan") throw new Error(`${account.name} is a ${account.kind} account, not a loan`);
  if (a.interest_category_id) exists(db, "categories", a.interest_category_id);
  let loan = db.value("SELECT id FROM loans WHERE account_id = ?", a.account_id);
  if (!loan) {
    const revolving = a.style === "revolving";
    if (!a.first_payment) throw new Error("a new loan needs first_payment");
    loan = db.insert(
      "INSERT INTO loans(account_id, style, compounding, frequency, first_payment, interest_category_id) VALUES(?, ?, ?, 'monthly', ?, ?)",
      a.account_id,
      revolving ? "revolving" : "amortizing",
      revolving ? "daily" : "semiannual",
      a.first_payment,
      db.value("SELECT id FROM categories WHERE name = ?", revolving ? "Interest paid" : "Mortgage interest"),
    );
  }
  db.run(
    `UPDATE loans SET style = COALESCE(?, style), compounding = COALESCE(?, compounding), frequency = COALESCE(?, frequency),
       first_payment = COALESCE(?, first_payment), interest_category_id = COALESCE(?, interest_category_id) WHERE id = ?`,
    a.style,
    a.compounding,
    a.frequency,
    a.first_payment,
    a.interest_category_id,
    loan,
  );
  // With no date given, an existing loan keeps its latest term's start date and edits it.
  const from =
    a.effective_from ??
    db.value("SELECT max(effective_from) FROM loan_terms WHERE loan_id = ?", loan) ??
    account.opening_date;
  db.run(
    `INSERT INTO loan_terms(loan_id, effective_from, rate_percent, payment) VALUES(?, ?, ?, ?)
     ON CONFLICT(loan_id, effective_from) DO UPDATE SET rate_percent = excluded.rate_percent, payment = excluded.payment`,
    loan,
    from,
    a.rate_percent,
    cents(a.payment),
  );
  return { summary: `Set ${account.name} to ${a.rate_percent}% with ${show(cents(a.payment))} payments`, id: loan };
}

interface Row {
  date: string;
  payment: number;
  interest: number;
  principal: number;
  owed: number;
}

/** Runs the loan forward from what is owed now, in cents. */
export function project(
  loan: Loan,
  owed: number,
  from: string,
  extra = 0,
  lumps: { date: string; amount: number }[] = [],
): Row[] {
  const anchor = dayOf(loan.first_payment),
    rows: Row[] = [];
  const waiting = lumps.filter((l) => l.date > from).sort((a, b) => (a.date < b.date ? -1 : 1));
  let due = loan.first_payment,
    prev = from;
  while (due <= from) due = advance(due, loan.frequency, anchor);
  while (owed > 0) {
    while (waiting[0]?.date < due) owed = Math.max(owed - waiting.shift()!.amount, 0);
    const charge = interest(loan, owed, due, daysBetween(prev, due)),
      regular = termOn(loan, due).payment + extra;
    // A few dollars left by rounding go on the last payment, as lenders do.
    const payment = owed + charge <= regular * 1.01 ? owed + charge : regular;
    if (payment <= charge && owed > 0)
      throw new Error(
        `the payment of ${show(regular)} doesn't cover the interest of ${show(charge)}, so this never gets paid off`,
      );
    owed -= payment - charge;
    if (rows.push({ date: due, payment, interest: charge, principal: payment - charge, owed }) > 5200)
      throw new Error("this takes more than 100 years to pay off");
    prev = due;
    due = advance(due, loan.frequency, anchor);
  }
  return rows;
}

const owedOn = (db: Db, account: number, on: string) => Math.max(-ledgerBalance(db, account, on), 0);
const total = (rows: Row[], key: "payment" | "interest" | "principal") => rows.reduce((n, r) => n + r[key], 0);

export const LoanGet = args({
  account_id: id(),
  extra_per_payment: opt(z.number().min(0), "What if you added this many dollars to every payment?"),
  lump_sums: opt(
    z.array(args({ date: date(), amount: z.number().min(0) })),
    "What if you made these one-time payments?",
  ),
  full_schedule: opt(z.boolean(), "Return every remaining payment instead of one row of totals per calendar year."),
});
export function loanGet(db: Db, a: In<typeof LoanGet>) {
  const loan = load(db, a.account_id),
    now = today(),
    owed = owedOn(db, a.account_id, now),
    term = termOn(loan, now);
  const extra = cents(a.extra_per_payment ?? 0),
    lumps = (a.lump_sums ?? []).map((l) => ({ ...l, amount: cents(l.amount) }));
  const paidOff = (rows: Row[]) => rows.at(-1)?.date ?? now;
  const present = (rows: Row[]) => {
    const list = a.full_schedule
      ? rows
      : [...Map.groupBy(rows, (r) => r.date.slice(0, 4)).values()].map((y) => ({
          ...y.at(-1)!,
          payment: total(y, "payment"),
          interest: total(y, "interest"),
          principal: total(y, "principal"),
        }));
    return {
      payoff_date: paidOff(rows),
      payments: rows.length,
      total_interest: dollars(total(rows, "interest")),
      schedule: list.map((r) => ({
        date: r.date,
        payment: dollars(r.payment),
        interest: dollars(r.interest),
        principal: dollars(r.principal),
        owed: dollars(r.owed),
      })),
    };
  };
  let base: Row[] | null = null,
    problem: string | undefined;
  // Still show the balance and terms for a loan whose payment is too small.
  try {
    base = project(loan, owed, now);
  } catch (e) {
    problem = (e as Error).message;
  }
  const more = extra || lumps.length ? project(loan, owed, now, extra, lumps) : null;
  return {
    account_id: a.account_id,
    owed: dollars(owed),
    rate_percent: term.rate_percent,
    payment: dollars(term.payment),
    frequency: loan.frequency,
    style: loan.style,
    terms: loan.terms.map((t) => ({ ...t, payment: dollars(t.payment) })),
    ...(base ? { as_is: present(base) } : { problem }),
    ...(more && { with_extra: present(more) }),
    ...(more &&
      base && {
        difference: {
          interest_saved: dollars(total(base, "interest") - total(more, "interest")),
          months_sooner: Math.floor((daysBetween(paidOff(more), paidOff(base)) * 12) / 365),
        },
      }),
  };
}

export const TransactionMove = args({
  transaction_ids: z.array(id()),
  account_id: id().describe("The other account."),
});
/** Oldest first, because each loan payment's interest depends on the ones before it. */
export function transactionMove(db: Db, a: In<typeof TransactionMove>) {
  const name = nameOf(db, "accounts", a.account_id),
    loan = isLoan(db, a.account_id);
  for (const t of a.transaction_ids) exists(db, "transactions", t);
  const txs = db.all(
    "SELECT id, amount FROM transactions WHERE id IN (SELECT value FROM json_each(?)) ORDER BY date, id",
    JSON.stringify(a.transaction_ids),
  );
  for (const t of txs) {
    if (loan && t.amount < 0) splitPayment(db, t.id, a.account_id, "you");
    else replaceSplits(db, t.id, [{ amount: t.amount, to_account_id: a.account_id }], "you");
  }
  return {
    summary: `Filed ${count(txs.length, "transaction")} as money moved ${txs.every((t) => t.amount > 0) ? "from" : "to"} ${name}`,
  };
}

/** Splits one payment into interest and principal from what was owed that day. */
export function splitPayment(db: Db, tx: number, account: number, source: string) {
  const loan = load(db, account);
  exists(db, "transactions", tx);
  const t = db.get("SELECT date, amount FROM transactions WHERE id = ?", tx)!;
  if (t.amount >= 0) throw new Error("a loan payment is money leaving your account");
  // Clear any earlier split first so redoing it gives the same answer.
  db.run("UPDATE splits SET to_account_id = NULL WHERE transaction_id = ? AND to_account_id = ?", tx, account);
  const last =
    db.value(
      "SELECT max(t.date) FROM splits s JOIN transactions t ON t.id = s.transaction_id WHERE s.to_account_id = ? AND t.date < ?",
      account,
      t.date,
    ) ?? db.value("SELECT opening_date FROM accounts WHERE id = ?", account);
  const charge = Math.min(
      interest(loan, owedOn(db, account, t.date), t.date, Math.max(daysBetween(last, t.date), 0)),
      -t.amount,
    ),
    principal = -t.amount - charge;
  replaceSplits(
    db,
    tx,
    [
      ...(charge ? [{ amount: -charge, category_id: loan.interest_category_id, memo: "Interest" }] : []),
      ...(principal ? [{ amount: -principal, to_account_id: account, memo: "Principal" }] : []),
    ],
    source,
  );
  return { interest: charge, principal };
}
