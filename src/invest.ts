// Investments: deposits, formulas, statements, and matching deposits to the bank.
import { z } from "zod";
import { worth } from "./accounts.ts";
import { ruleSave } from "./categorize.ts";
import type { Db } from "./db.ts";
import { FUNCTIONS } from "./formula.ts";
import { VARS, compile, flowsOf, formulaValue, formulas, mode, series, valuesAt, versionsOf } from "./growth.ts";
import { book, brokerage, priced } from "./holdings.ts";
import { insertTx, ledgerBalance, link, markReviewed, readTxs, replaceSplits, unlink } from "./ledger.ts";
import { nameless, ruleText } from "./merchants.ts";
import {
  type In,
  addDays,
  addMonths,
  args,
  cents,
  count,
  date,
  daysBetween,
  dollars,
  exists,
  filled,
  id,
  opt,
  show,
  today,
} from "./util.ts";

/** The same movements for people to read, with the bank transaction behind each one. deposit_id means it was typed in here. */
const depositsOf = (db: Db, account: number) =>
  db
    .all(
      `SELECT opening_date AS date, opening_balance AS amount, NULL AS deposit_id, NULL AS transaction_id, NULL AS payee, NULL AS account, NULL AS note FROM accounts WHERE id = $id AND opening_balance <> 0
   UNION ALL SELECT d.date, d.amount, d.id, b.id, b.payee, a.name, CASE WHEN d.external_id IS NOT NULL THEN d.payee END FROM transactions d
     LEFT JOIN transactions b ON b.transfer_id = d.transfer_id AND b.id <> d.id LEFT JOIN accounts a ON a.id = b.account_id WHERE d.account_id = $id
   UNION ALL SELECT t.date, -s.amount, NULL, t.id, t.payee, a.name, NULL FROM splits s JOIN transactions t ON t.id = s.transaction_id JOIN accounts a ON a.id = t.account_id WHERE s.to_account_id = $id
   ORDER BY 1, 3, 4`,
      { id: account },
    )
    .map((d) => ({ ...d, amount: dollars(d.amount) })) as {
    date: string;
    amount: number;
    deposit_id: number | null;
    transaction_id: number | null;
    payee: string | null;
    account: string | null;
    note: string | null;
  }[];

export function investment(db: Db, account: number): { name: string; kind: string } {
  exists(db, "accounts", account);
  const a = db.get("SELECT name, kind FROM accounts WHERE id = ?", account) as { name: string; kind: string };
  if (a.kind !== "investment" && a.kind !== "asset")
    throw new Error(`${a.name} is a ${a.kind} account. This only works on investment and asset accounts`);
  return a;
}

/** Stored for "from the first deposit", so deposits entered later with an older date still grow. */
const ALWAYS = "1900-01-01";
const starts = (from: string) => (from === ALWAYS ? null : from);
const params = () =>
  opt(z.record(z.string(), z.number()), 'Named numbers used in the formula, such as {"rate": 0.08}.');

export const FormulaSave = args({
  account_id: id(),
  mode: mode(),
  formula: z.string().describe("For example `deposit * (1 + rate * days / 365)`."),
  params: params(),
  effective_from: opt(
    date(),
    "Growth before this date keeps the earlier formula. Leave out to use this one from the first deposit.",
  ),
});
export function formulaSave(db: Db, a: In<typeof FormulaSave>) {
  const { name } = investment(db, a.account_id),
    from = a.effective_from ?? ALWAYS,
    formula = a.formula.trim();
  compile(from, a.mode, formula, a.params ?? {});
  const other = db.value(
    "SELECT mode FROM formulas WHERE account_id = ? AND effective_from <> ? AND mode <> ? LIMIT 1",
    a.account_id,
    from,
    a.mode,
  );
  if (other) throw new Error(`this account already uses a ${other} formula. Every version has to use the same mode`);
  db.run(
    `INSERT INTO formulas(account_id, effective_from, mode, formula, params) VALUES(?, ?, ?, ?, ?)
     ON CONFLICT(account_id, effective_from) DO UPDATE SET mode = excluded.mode, formula = excluded.formula, params = excluded.params`,
    a.account_id,
    from,
    a.mode,
    formula,
    JSON.stringify(a.params ?? {}),
  );
  // A formula can parse and still blow up on real deposits, so run it before keeping it.
  return {
    summary: `Set the formula for ${name}`,
    value_today: dollars(formulaValue(db, a.account_id, today()) ?? 0),
    effective_from: starts(from),
  };
}

export const FormulaDelete = args({
  account_id: id(),
  effective_from: opt(date(), "Date of the version to remove. Leave out to remove all of them."),
});
export function formulaDelete(db: Db, a: In<typeof FormulaDelete>) {
  const { name } = investment(db, a.account_id);
  if (
    !db.run("DELETE FROM formulas WHERE account_id = $id AND ($from IS NULL OR effective_from = $from)", {
      id: a.account_id,
      from: a.effective_from,
    })
  ) {
    throw new Error(`${name} has no formula to remove for that date`);
  }
  return { summary: `Removed the formula from ${name}` };
}

export const FormulaPreview = args({
  mode: mode(),
  formula: z.string(),
  params: params(),
  account_id: opt(id(), "Use this account's real deposits."),
  deposits: opt(
    z.array(args({ date: date(), amount: z.number() })),
    "Made-up deposits, used when there is no account. Defaults to $10,000 today.",
  ),
  months: opt(z.number().int().min(1).max(600), "How far ahead to project. Defaults to 60 months."),
});
export function formulaPreview(db: Db, a: In<typeof FormulaPreview>) {
  if (a.account_id) investment(db, a.account_id);
  let flows = a.account_id ? flowsOf(db, a.account_id) : (a.deposits ?? []);
  if (!flows.length) flows = [{ date: today(), amount: 10_000 }];
  flows = [...flows].sort((x, y) => (x.date < y.date ? -1 : 1));
  const first = flows[0].date,
    now = today();
  return {
    points: series(
      [compile(first, a.mode, a.formula, a.params ?? {})],
      flows,
      first,
      addMonths(now > first ? now : first, a.months ?? 60),
    ),
    variables: VARS[a.mode],
    functions: FUNCTIONS,
  };
}

export const InvestmentGet = args({
  account_id: id(),
  months_ahead: opt(z.number().int().min(0).max(600), "Months to project past today. Defaults to 24."),
});
export function investmentGet(db: Db, a: In<typeof InvestmentGet>) {
  const { name, kind } = investment(db, a.account_id),
    versions = versionsOf(db, a.account_id),
    flows = flowsOf(db, a.account_id),
    now = today();
  const shares = book(db, a.account_id),
    value = worth(db, a.account_id, kind, now, shares),
    deposited = ledgerBalance(db, a.account_id, now);
  const checks = db.all("SELECT id, date, value FROM valuations WHERE account_id = ? ORDER BY date", a.account_id);
  // With prices there's something to show for every day, and otherwise only for days when something is known.
  const from = flows[0]?.date ?? now,
    span = daysBetween(from, now),
    step = Math.max(Math.ceil(span / 250), 1);
  const daily =
    !versions.length && priced(shares, now, checks.at(-1)?.date)
      ? Array.from({ length: Math.max(Math.floor(span / step), 0) }, (_, i) => addDays(from, i * step)).filter(
          (d) => step > 1 || ((Date.parse(d) / 86_400_000 + 4) % 7) % 6 !== 0,
        )
      : [];
  const expected = versions.length
    ? valuesAt(
        versions,
        flows,
        checks.map((c) => c.date),
      ).map(cents)
    : null;
  return {
    account_id: a.account_id,
    name,
    value: dollars(value),
    deposited: dollars(deposited),
    growth: dollars(value - deposited),
    formulas: formulas(db, a.account_id).map((m) => ({ ...m, effective_from: starts(m.effective_from) })),
    statements: checks.map((c, i) => ({
      id: c.id,
      date: c.date,
      value: dollars(c.value),
      ...(expected && { formula_value: dollars(expected[i]), drift: dollars(c.value - expected[i]) }),
    })),
    deposits: depositsOf(db, a.account_id),
    points:
      versions.length && flows.length
        ? series(
            versions,
            flows,
            flows[0].date,
            addMonths(now > flows[0].date ? now : flows[0].date, a.months_ahead ?? 24),
          )
        : [...new Set([...flows.map((f) => f.date), ...checks.map((c) => c.date as string), ...daily, now])]
            .filter((d) => d <= now)
            .sort()
            .map((date) => ({
              date,
              value: dollars(worth(db, a.account_id, kind, date, shares)),
              deposited: dollars(ledgerBalance(db, a.account_id, date)),
            })),
    ...brokerage(db, a.account_id, priced(shares, now, checks.at(-1)?.date)),
    today: now,
  };
}

export const DepositAdd = args({
  account_id: id(),
  date: date(),
  amount: z.number().describe("Dollars. Use a negative amount for a withdrawal."),
  from_account_id: opt(id(), "Account the money came from. Adds a matching linked transfer there."),
  memo: opt(z.string()),
});
export function depositAdd(db: Db, a: In<typeof DepositAdd>) {
  const { name } = investment(db, a.account_id),
    amount = cents(a.amount),
    raw = amount > 0 ? `Deposit to ${name}` : `Withdrawal from ${name}`;
  if (!amount) throw new Error("the deposit can't be zero");
  const add = (account_id: number, amount: number) =>
    insertTx(db, { account_id, date: a.date, amount, raw, memo: a.memo });
  const tx = add(a.account_id, amount);
  if (a.from_account_id) {
    exists(db, "accounts", a.from_account_id);
    link(db, tx, add(a.from_account_id, -amount), "you");
  } else markReviewed(db, tx, "you");
  return { summary: `${raw}, ${show(amount)}`, id: tx };
}

// ---------- matching deposits to the bank ----------

export const DepositCandidates = args({
  account_id: id(),
  text: opt(z.string(), "Only transactions whose payee, description or amount contains this."),
  limit: opt(z.number().int().min(1), "Defaults to 200."),
});
/** Bank transactions nobody has filed yet, likeliest first. */
export function depositCandidates(db: Db, a: In<typeof DepositCandidates>) {
  const { name } = investment(db, a.account_id),
    deposits = depositsOf(db, a.account_id),
    typed = deposits.filter((d) => d.deposit_id && !d.transaction_id);
  // Without a name, only the same amount as one already here says anything.
  const known = new Set(deposits.map((d) => d.payee).filter(Boolean)),
    sizes = new Set(deposits.map((d) => cents(d.amount))),
    words = name
      .toUpperCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2 && !["LOAN", "THE", "ACCOUNT", "INVESTMENT", "FUND"].includes(w));
  const text = filled(a.text)?.toUpperCase().replace(/^\$/, "");
  const rows = readTxs(
    db,
    `WHERE t.account_id <> ? AND a.kind NOT IN ('investment', 'loan', 'asset') AND t.transfer_id IS NULL AND t.amount <> 0
    AND NOT EXISTS(SELECT 1 FROM splits s WHERE s.transaction_id = t.id AND (s.category_id IS NOT NULL OR s.to_account_id IS NOT NULL)) ORDER BY t.date DESC, t.id DESC`,
    a.account_id,
  )
    .filter(
      (t) =>
        !text ||
        `${t.payee} ${t.description} ${t.amount.toFixed(2)}`.toUpperCase().includes(text.replace(/,(?=\d{3})/g, "")),
    )
    .map((t) => {
      const said = `${t.payee} ${t.description}`.toUpperCase().split(/[^\p{L}\p{N}]+/u);
      return {
        id: t.id as number,
        date: t.date as string,
        payee: t.payee as string,
        account: t.account as string,
        amount: t.amount as number,
        likely:
          (known.has(t.payee) && (!nameless(t.description) || sizes.has(-cents(t.amount)))) ||
          words.some((w) => said.includes(w)),
        same_as: typed
          .filter((d) => cents(d.amount) === -cents(t.amount))
          .map((d) => ({ deposit_id: d.deposit_id!, date: d.date })),
      };
    });
  return {
    total: rows.length,
    transactions: rows.sort((x, y) => Number(y.likely) - Number(x.likely)).slice(0, a.limit ?? 200),
  };
}

export const DepositMatch = args({
  account_id: id(),
  matches: z
    .array(
      args({
        transaction_id: id(),
        deposit_id: opt(
          id(),
          "A deposit typed in by hand that is this same money, so it isn't counted twice. It takes the bank's date.",
        ),
      }),
    )
    .min(1),
  always: opt(z.boolean(), "Also send future transactions from the same payees here automatically."),
});
export function depositMatch(db: Db, a: In<typeof DepositMatch>) {
  const { name } = investment(db, a.account_id),
    rules = new Set<string>();
  for (const m of a.matches) {
    const t = db.get(
      "SELECT id, account_id, date, amount, raw, EXISTS(SELECT 1 FROM splits s WHERE s.transaction_id = t.id AND s.to_account_id = ?) AS here FROM transactions t WHERE id = ?",
      a.account_id,
      m.transaction_id,
    );
    if (!t) throw new Error(`there is no transaction with id ${m.transaction_id}`);
    if (t.account_id === a.account_id || t.here) throw new Error(`transaction ${t.id} is already in ${name}`);
    if (m.deposit_id) {
      const d = db.get(
        "SELECT id, amount FROM transactions WHERE id = ? AND account_id = ?",
        m.deposit_id,
        a.account_id,
      );
      if (!d) throw new Error(`there is no deposit with id ${m.deposit_id} in ${name}`);
      if (d.amount !== -t.amount)
        throw new Error(`the deposit is ${show(d.amount)} but the bank transaction is ${show(t.amount)}`);
      link(db, t.id, d.id, "you");
      db.run("UPDATE transactions SET date = ? WHERE id = ?", t.date, d.id);
    } else replaceSplits(db, t.id, [{ amount: t.amount, to_account_id: a.account_id }], "you");
    const text = a.always && ruleText(t.raw);
    if (text) rules.add(text);
  }
  for (const contains of rules) {
    if (!db.value("SELECT 1 FROM rules WHERE upper(contains) = ? AND to_account_id = ?", contains, a.account_id))
      ruleSave(db, { contains, to_account_id: a.account_id, apply_now: false });
  }
  return {
    summary: `Matched ${count(a.matches.length, "bank transaction")} to ${name}`,
    deposited: dollars(ledgerBalance(db, a.account_id, today())),
    rules: [...rules],
  };
}

export const DepositUnmatch = args({ account_id: id(), transaction_id: id().describe("The bank transaction.") });
export function depositUnmatch(db: Db, a: In<typeof DepositUnmatch>) {
  const { name } = investment(db, a.account_id),
    t = db.get("SELECT amount FROM transactions WHERE id = ?", a.transaction_id);
  const typed = db.value(
    "SELECT d.id FROM transactions b JOIN transactions d ON d.transfer_id = b.transfer_id AND d.account_id = ? WHERE b.id = ?",
    a.account_id,
    a.transaction_id,
  );
  if (typed) {
    unlink(db, a.transaction_id);
    // The typed deposit stays, and only the bank side needs another look.
    markReviewed(db, typed, "you");
  } else {
    if (
      !t ||
      !db.value("SELECT 1 FROM splits WHERE transaction_id = ? AND to_account_id = ?", a.transaction_id, a.account_id)
    )
      throw new Error(`that transaction isn't matched to ${name}`);
    replaceSplits(db, a.transaction_id, [{ amount: t.amount }], "you");
    db.run("UPDATE transactions SET reviewed = 0, source = NULL WHERE id = ?", a.transaction_id);
  }
  return { summary: `Unmatched a bank transaction from ${name}` };
}

export const ValuationSet = args({
  account_id: id(),
  date: date().describe("Date on the statement."),
  value: opt(z.number(), "What the statement says it's worth. Leave out to remove the entry for that date."),
});
export function valuationSet(db: Db, a: In<typeof ValuationSet>) {
  const { name } = investment(db, a.account_id);
  if (a.value == null) {
    db.run("DELETE FROM valuations WHERE account_id = ? AND date = ?", a.account_id, a.date);
    return { summary: `Removed a statement value from ${name}` };
  }
  db.run(
    "INSERT INTO valuations(account_id, date, value) VALUES(?, ?, ?) ON CONFLICT(account_id, date) DO UPDATE SET value = excluded.value",
    a.account_id,
    a.date,
    cents(a.value),
  );
  return { summary: `${name} was worth ${show(cents(a.value))} on ${a.date}` };
}
