import assert from "node:assert/strict";
import { test } from "node:test";
import { type Loan, project } from "../src/loans.ts";
import { near, open } from "./helpers.ts";

test("a Canadian mortgage pays off on time", () => {
  const loan = (payment: number): Loan => ({
    style: "amortizing",
    compounding: "semiannual",
    frequency: "monthly",
    first_payment: "2026-02-01",
    interest_category_id: null,
    terms: [{ effective_from: "2026-01-01", rate_percent: 5, payment }],
  });
  // $500,000 at 5% compounded twice a year over 25 years is $2,908.02 a month.
  const base = project(loan(290802), 50_000_000, "2026-01-01");
  assert.equal(base.length, 300);
  assert.equal(base[0].interest, 206196);
  assert.equal(
    base.reduce((n, r) => n + r.principal, 0),
    50_000_000,
  );
  assert.ok(
    project(loan(290802), 50_000_000, "2026-01-01", 50000, [{ date: "2027-06-15", amount: 1_000_000 }]).length < 300,
  );
  assert.throws(() => project(loan(100000), 50_000_000, "2026-01-01"), /never gets paid off/);
});

test("mortgage payments split through a rule", (t) => {
  const c = open(t),
    chq = c.account("Chequing", "chequing", 10000),
    loan = c.account("Mortgage", "loan", -500000);
  c.run("loan_save", {
    account_id: loan,
    rate_percent: 5,
    payment: 2908.02,
    first_payment: "2026-02-01",
    effective_from: "2026-01-01",
  });
  c.run("rule_save", { contains: "mtg pymt", to_account_id: loan });
  assert.equal(
    c.load(chq, "2026-02-01,MTG PYMT 123,-2908.02\n2026-03-01,MTG PYMT 124,-2908.02").filed_automatically,
    2,
  );
  const [march, feb] = c.run("transaction_search", { text: "$2,908.02" }).transactions;
  assert.deepEqual(
    [...feb.splits, march.splits[0]].map((s: any) => s.amount),
    [-2061.96, -846.06, -2058.47],
  );
  assert.equal(c.balance(loan), -498304.39);
  assert.equal(c.spent(), 4120.43);
  assert.equal(c.run("transaction_search", { categories: { ids: [c.category("Mortgage interest")] } }).sum, -4120.43);
  const g = c.run("loan_get", { account_id: loan, extra_per_payment: 500 });
  assert.ok(g.difference.interest_saved > 50000 && g.difference.months_sooner > 12);
  near(
    g.as_is.schedule.reduce((n: number, y: any) => n + y.principal, 0),
    g.owed,
  );
});
