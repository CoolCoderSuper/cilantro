// Bills, subscriptions and regular income.
import { z } from "zod";
import { RECURRING } from "./merchants.ts";
import type { Db } from "./db.ts";
import {
  type Id,
  type In,
  addDays,
  advance,
  args,
  date,
  dayOf,
  daysBetween,
  dollars,
  exists,
  filled,
  id,
  maybeCents,
  maybeDollars,
  nameOf,
  opt,
  round2,
  today,
} from "./util.ts";

const CADENCE = ["weekly", "biweekly", "semimonthly", "monthly", "quarterly", "yearly"] as const;
type Cadence = (typeof CADENCE)[number];
/** Gap in days that counts, how far from the due date a payment can land, and how many fall in a month. */
const RHYTHM: Record<Cadence, { gap: [number, number]; window: number; perMonth: number }> = {
  weekly: { gap: [6, 8], window: 2, perMonth: 52 / 12 },
  biweekly: { gap: [13, 15], window: 4, perMonth: 26 / 12 },
  semimonthly: { gap: [12, 19], window: 5, perMonth: 2 },
  monthly: { gap: [26, 35], window: 10, perMonth: 1 },
  quarterly: { gap: [84, 98], window: 20, perMonth: 1 / 3 },
  yearly: { gap: [350, 380], window: 30, perMonth: 1 / 12 },
};

export const BillList = args({ include_ended: opt(z.boolean(), "Include bills that have ended.") });
export function billList(db: Db, a: In<typeof BillList>) {
  const now = today(),
    monthly = { bills: 0, income: 0 };
  const bills = db
    .all(
      `SELECT b.id, b.name, b.kind, b.amount, b.cadence, b.next_due, b.ended, b.merchant_id, b.account_id, a.name AS account,
       l.id AS last_transaction_id, l.date AS last_paid, l.amount AS last_amount
     FROM bills b LEFT JOIN accounts a ON a.id = b.account_id
     LEFT JOIN transactions l ON l.id = (SELECT id FROM transactions t WHERE t.bill_id = b.id ORDER BY date DESC, id DESC LIMIT 1)
     WHERE b.ended = 0 OR ? ORDER BY b.ended, b.next_due, b.name`,
      a.include_ended ?? false,
    )
    .map(({ ended, ...b }) => {
      const days = daysBetween(now, b.next_due),
        off = Math.abs((b.last_amount ?? b.amount) - b.amount);
      if (!ended)
        monthly[b.kind === "income" ? "income" : "bills"] += dollars(b.amount) * RHYTHM[b.cadence as Cadence].perMonth;
      return {
        ...b,
        amount: dollars(b.amount),
        last_amount: maybeDollars(b.last_amount),
        days_until: days,
        // A few days of grace, since banks post late.
        state: ended ? "ended" : days < -3 ? "late" : days <= 7 ? "due_soon" : "upcoming",
        // More than 3% and more than a dollar, so tax rounding doesn't raise a flag.
        amount_changed: off > 100 && off * 100 > Math.abs(b.amount) * 3,
      } as Record<string, any>;
    });
  return { bills, monthly_total: { bills: round2(monthly.bills), income: round2(monthly.income) } };
}

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)];

/** Finds a regular rhythm in a merchant's charges, or nothing. Needs less proof when the bank marked them as recurring. */
export function rhythm(
  seen: { date: string; amount: number }[],
  marked = false,
): { cadence: Cadence; varies: boolean } | null {
  if (seen.length < 2) return null;
  const gaps = seen.slice(1).map((s, i) => daysBetween(seen[i].date, s.date)),
    mid = median(gaps);
  // Single gaps look alike once weekends and holidays move them. The average doesn't: 14 days against 15.2.
  const twiceAMonth = mid >= 12 && mid <= 19 && gaps.reduce((a, b) => a + b, 0) / gaps.length >= 14.5;
  const cadence = twiceAMonth
    ? "semimonthly"
    : CADENCE.find((c) => c !== "semimonthly" && mid >= RHYTHM[c].gap[0] && mid <= RHYTHM[c].gap[1]);
  if (!cadence) return null;
  const [lo, hi] = RHYTHM[cadence].gap,
    regular = gaps.filter((g) => g >= lo && g <= hi).length;
  if (seen.length < (marked || cadence === "yearly" ? 2 : 3) || regular * 4 < gaps.length * (marked ? 2 : 3))
    return null;
  const typical = median(seen.map((s) => Math.abs(s.amount)));
  const varies =
    seen.filter((s) => Math.abs(Math.abs(s.amount) - typical) * 20 <= typical).length * 4 < seen.length * 3;
  // Weekly coffee is a habit, not a bill. Pay can vary with hours, so it only has to be close.
  const pay =
    seen[0].amount > 0 && seen.filter((s) => Math.abs(s.amount - typical) * 3 <= typical).length * 4 >= seen.length * 3;
  return varies && !pay && !marked && ["weekly", "biweekly", "semimonthly"].includes(cadence)
    ? null
    : { cadence, varies };
}

export function billCandidates(db: Db) {
  const rows = db.all(
    `SELECT t.id, t.date, t.amount, t.raw, t.account_id, t.merchant_id, m.name, (SELECT max(date) FROM transactions x WHERE x.account_id = t.account_id) AS newest
     FROM transactions t JOIN merchants m ON m.id = t.merchant_id
     WHERE m.never_bill = 0 AND t.bill_id IS NULL AND t.transfer_id IS NULL AND t.amount <> 0 AND t.date >= date('now', '-800 days')
       AND t.account_id NOT IN (SELECT id FROM accounts WHERE kind = 'investment')
       AND NOT EXISTS(SELECT 1 FROM bills b WHERE b.merchant_id = m.id) ORDER BY t.date, t.id`,
  ) as {
    id: number;
    date: string;
    amount: number;
    raw: string;
    account_id: number;
    merchant_id: number;
    name: string;
    newest: string;
  }[];
  const candidates = [...Map.groupBy(rows, (r) => `${r.merchant_id}${r.amount < 0}`).values()].flatMap((seen) => {
    const r = rhythm(
        seen,
        seen.every((s) => RECURRING.test(s.raw)),
      ),
      last = seen.at(-1)!;
    if (!r) return [];
    const next = advance(last.date, r.cadence, dayOf(last.date));
    // Compare with the newest data in the account, not today, so old imports still work.
    if (last.newest > addDays(next, RHYTHM[r.cadence].window)) return [];
    return [
      {
        merchant_id: last.merchant_id,
        name: last.name,
        kind: last.amount < 0 ? "bill" : "income",
        cadence: r.cadence,
        amount: dollars(last.amount),
        amount_varies: r.varies,
        times_seen: seen.length,
        last_date: last.date,
        next_due: next,
        account_id: last.account_id,
        transaction_ids: seen.map((s) => s.id),
      },
    ];
  });
  return { candidates: candidates.sort((a, b) => b.times_seen - a.times_seen) };
}

export const BillSave = args({
  id: opt(id(), "Leave out to create a new one."),
  name: opt(z.string()),
  kind: opt(z.enum(["bill", "subscription", "income"])),
  merchant_id: opt(id(), "Links future transactions from this merchant automatically."),
  account_id: opt(id()),
  amount: opt(z.number(), "Dollars. Bills are negative, income is positive."),
  cadence: opt(z.enum(CADENCE)),
  next_due: opt(date()),
  ended: opt(z.boolean(), "True stops tracking it but keeps the history."),
});
export function billSave(db: Db, a: In<typeof BillSave>) {
  if (a.merchant_id) exists(db, "merchants", a.merchant_id);
  if (a.account_id) exists(db, "accounts", a.account_id);
  const amount = maybeCents(a.amount),
    name = filled(a.name),
    anchor = a.next_due && dayOf(a.next_due);
  let bill = a.id;
  if (bill) {
    exists(db, "bills", bill);
    db.run(
      `UPDATE bills SET name = COALESCE(?, name), kind = COALESCE(?, kind), merchant_id = COALESCE(?, merchant_id), account_id = COALESCE(?, account_id),
         amount = COALESCE(?, amount), cadence = COALESCE(?, cadence), next_due = COALESCE(?, next_due), anchor_day = COALESCE(?, anchor_day),
         ended = COALESCE(?, ended) WHERE id = ?`,
      name,
      a.kind,
      a.merchant_id,
      a.account_id,
      amount,
      a.cadence,
      a.next_due,
      anchor,
      a.ended,
      bill,
    );
  } else {
    for (const [what, v] of [
      ["a name", name],
      ["an amount", amount],
      ["a cadence", a.cadence],
      ["next_due", a.next_due],
    ])
      if (!v) throw new Error(`a new bill needs ${what}`);
    bill = db.insert(
      "INSERT INTO bills(name, kind, merchant_id, account_id, amount, cadence, next_due, anchor_day) VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
      name,
      a.kind ?? "bill",
      a.merchant_id,
      a.account_id,
      amount,
      a.cadence,
      a.next_due,
      anchor,
    );
    if (a.merchant_id) {
      db.run("UPDATE merchants SET never_bill = 0 WHERE id = ?", a.merchant_id);
      db.run(
        `UPDATE transactions SET bill_id = $bill WHERE merchant_id = $merchant AND bill_id IS NULL AND transfer_id IS NULL
           AND (amount < 0) = ($amount < 0) AND abs(amount - $amount) * 2 <= abs($amount)`,
        { bill, merchant: a.merchant_id, amount },
      );
    }
  }
  return { summary: `Saved bill ${nameOf(db, "bills", bill)}`, id: bill };
}

export function billDelete(db: Db, a: In<typeof Id>) {
  const name = nameOf(db, "bills", a.id);
  db.run("UPDATE transactions SET bill_id = NULL WHERE bill_id = ?", a.id);
  db.run("DELETE FROM bills WHERE id = ?", a.id);
  return { summary: `Deleted bill ${name}` };
}

export const NotABill = args({ merchant_id: id() });
export function notABill(db: Db, a: In<typeof NotABill>) {
  const name = nameOf(db, "merchants", a.merchant_id);
  db.run("UPDATE merchants SET never_bill = 1 WHERE id = ?", a.merchant_id);
  return { summary: `${name} is not a bill, and won't be asked about again` };
}

export const BillMatch = args({
  transaction_id: id(),
  bill_id: opt(id(), "Leave out to unlink the transaction from its bill."),
});
export function billMatch(db: Db, a: In<typeof BillMatch>) {
  exists(db, "transactions", a.transaction_id);
  if (!a.bill_id) {
    db.run("UPDATE transactions SET bill_id = NULL WHERE id = ?", a.transaction_id);
    return { summary: "Unlinked a transaction from its bill" };
  }
  const name = nameOf(db, "bills", a.bill_id);
  if (db.value("SELECT transfer_id FROM transactions WHERE id = ?", a.transaction_id))
    throw new Error("this is a transfer between your accounts, so it can't also be a bill payment");
  pay(db, a.transaction_id, a.bill_id);
  return { summary: `Marked ${name} as paid` };
}

/** Links the payment and moves the due date past it. */
function pay(db: Db, tx: number, bill: number) {
  db.run("UPDATE transactions SET bill_id = ? WHERE id = ?", bill, tx);
  const b = db.get("SELECT cadence, next_due, anchor_day FROM bills WHERE id = ?", bill)!;
  // Paying up to a window early still counts for that due date.
  const covered = addDays(
    db.value("SELECT date FROM transactions WHERE id = ?", tx),
    RHYTHM[b.cadence as Cadence].window,
  );
  let next: string = b.next_due;
  while (next <= covered) next = advance(next, b.cadence, b.anchor_day);
  db.run("UPDATE bills SET next_due = ? WHERE id = ?", next, bill);
}

/** Links new transactions to the bill they pay, when the merchant and amount fit. */
export function matchNew(db: Db, ids: number[]) {
  const hits = ids.flatMap(
    (tx) =>
      db.get(
        `SELECT t.id AS tx, b.id AS bill, t.date FROM transactions t JOIN bills b ON b.merchant_id = t.merchant_id
     WHERE t.id = ? AND t.bill_id IS NULL AND t.transfer_id IS NULL AND b.ended = 0 AND (t.amount < 0) = (b.amount < 0)
       AND abs(t.amount - b.amount) * 2 <= abs(b.amount) ORDER BY abs(t.amount - b.amount) LIMIT 1`,
        tx,
      ) ?? [],
  );
  // Oldest first, so several months in one import walk the due date forward.
  for (const h of hits.sort((a, b) => (a.date < b.date ? -1 : 1))) pay(db, h.tx, h.bill);
}
