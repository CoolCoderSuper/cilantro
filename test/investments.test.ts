import assert from "node:assert/strict";
import { test } from "node:test";
import { type Vars, parseFormula } from "../src/formula.ts";
import { type Flow, compile, valuesAt } from "../src/growth.ts";
import { today } from "../src/util.ts";
import { ago, near, open } from "./helpers.ts";

test("formulas", () => {
  const run = (src: string, vars: Vars = {}) => parseFormula(src, Object.keys(vars))(vars);
  for (const [src, want] of [
    ["2 + 3 * 4", 14],
    ["(2 + 3) * 4", 20],
    ["2 ^ 3 ^ 2", 512],
    ["-2 ^ 2", -4],
    ["10 - 3 - 2", 5],
    ["2 ^ -1", 0.5],
    ["1 + 2 > 2", 1],
    ["8% * 100", 8],
    ["round(1.2345, 2)", 1.23],
  ] as const)
    assert.equal(run(src), want, src);
  assert.equal(run("if(x == 0, 0, 1 / x)", { x: 0 }), 0);
  assert.equal(run("tier(x, 10000, 0.03, 0.05)", { x: 15000 }), 550);
  for (const src of [
    "",
    "1 +",
    "(1",
    "1)",
    "foo",
    "foo(1)",
    "min()",
    "if(1,2)",
    "1 / 0",
    "2 $ 3",
    "1 2",
    "tier(1,2,3)",
    "1..2",
    "ln(0)",
    "constructor(1)",
    "(".repeat(500),
    "-".repeat(1500),
  ]) {
    assert.throws(() => run(src), Error, `${src} should fail`);
  }
});

test("investment growth", () => {
  const simple = "deposit * (1 + rate * days / 365)";
  const at = (
    versions: [string, "per_deposit" | "daily" | "monthly", string, Vars][],
    flows: Flow[],
    ...dates: string[]
  ) =>
    valuesAt(
      versions.map((v) => compile(...v)),
      flows,
      dates,
    );
  const [before, start, end] = at(
    [["2026-01-01", "per_deposit", simple, { rate: 0.08 }]],
    [
      { date: "2026-01-01", amount: 10000 },
      { date: "2026-07-01", amount: 5000 },
    ],
    "2025-12-31",
    "2026-01-01",
    "2026-12-31",
  );
  near(before, 0);
  near(start, 10000);
  near(end, 15998.36);
  // A new rate keeps the growth from the old one.
  const [y1, y2] = at(
    [
      ["2025-01-01", "per_deposit", simple, { rate: 0.08 }],
      ["2026-01-01", "per_deposit", simple, { rate: 0.1 }],
    ],
    [{ date: "2025-01-01", amount: 1000 }],
    "2026-01-01",
    "2027-01-01",
  );
  near(y1, 1080);
  near(y2, 1180);
  near(
    at(
      [["2026-01-01", "per_deposit", "deposit * 0.98 * 1.05 ^ years", {}]],
      [{ date: "2026-01-01", amount: 1000 }],
      "2026-01-01",
    )[0],
    980,
  );
  near(
    at(
      [["2025-01-01", "daily", "balance * (1 + rate / 365)", { rate: 0.08 }]],
      [{ date: "2025-01-01", amount: 10000 }],
      "2026-01-01",
    )[0],
    10832.78,
  );
  const [jan, feb, mar] = at(
    [["2026-01-01", "monthly", "balance + avg_balance * 0.12 / 12", {}]],
    [
      { date: "2026-01-01", amount: 1000 },
      { date: "2026-02-15", amount: 1000 },
    ],
    "2026-01-31",
    "2026-02-01",
    "2026-03-01",
  );
  near(jan, 1000);
  near(feb, 1010);
  near(mar, 2025.1);
});

test("a custom investment from deposit to statement", (t) => {
  const c = open(t),
    chq = c.account("Chequing", "chequing", 20000),
    inv = c.account("Private loan", "investment");
  const formula = {
    account_id: inv,
    mode: "per_deposit",
    formula: "deposit * (1 + rate * days / 365)",
    params: { rate: 0.08 },
  };
  // Saved before the deposit exists, and still covers it.
  assert.equal(c.run("formula_save", formula).effective_from, null);
  c.run("deposit_add", { account_id: inv, date: ago(365), amount: 10000, from_account_id: chq });
  assert.deepEqual([c.balance(chq), c.balance(inv)], [10000, 10800]);
  c.run("valuation_set", { account_id: inv, date: today(), value: 10790 });
  const g = c.run("investment_get", { account_id: inv });
  assert.deepEqual([g.statements[0].drift, g.growth], [-10, 800]);
  assert.match(c.fails("formula_save", { ...formula, formula: "deposit * intrest" }), /intrest/);
  c.fails("formula_save", { ...formula, formula: "deposit / 0" });
  c.fails("formula_save", { ...formula, account_id: chq });
  assert.equal(c.balance(inv), 10800);
  // Putting money in isn't earning it.
  assert.equal(c.earned(), 0);
  // With no formula, later deposits add to the last statement.
  const b = c.account("Brokerage", "investment");
  c.run("deposit_add", { account_id: b, date: ago(60), amount: 1000 });
  c.run("valuation_set", { account_id: b, date: ago(30), value: 1100 });
  c.run("deposit_add", { account_id: b, date: ago(10), amount: 500 });
  assert.equal(c.balance(b), 1600);
});

test("bank transactions match to an investment without counting twice", (t) => {
  const c = open(t),
    chq = c.account("Chequing", "chequing"),
    loan = c.account("Ben Loan", "investment");
  c.run("deposit_add", { account_id: loan, date: "2026-03-22", amount: 3000 });
  c.load(
    chq,
    "2026-01-11,[CW]INTERAC ETRNSFR SENT BEN SMITH 20260112E08475,-3000.00\n2026-02-13,[CW]INTERAC ETRNSFR SENT BEN SMITH 20260443F1245,-3000.00\n2026-03-01,[CW]INTERAC ETRNSFR RECVD BEN SMITH 20260608094061,100.00\n2026-03-02,LCBO,-20.00",
  );
  assert.equal(c.spent(), 6020, "counted as spent until you say otherwise");
  const found = c.run("deposit_candidates", { account_id: loan }).transactions,
    [back, second, first] = found,
    before = c.snapshot();
  assert.deepEqual(
    found.map((x: any) => [x.amount, x.likely, x.same_as.length]),
    [
      [100, true, 0],
      [-3000, true, 1],
      [-3000, true, 1],
      [-20, false, 0],
    ],
  );
  assert.equal(c.run("deposit_candidates", { account_id: loan, text: "$3,000" }).total, 2);
  const typed = first.same_as[0].deposit_id;
  c.fails("deposit_match", { account_id: loan, matches: [{ transaction_id: back.id, deposit_id: typed }] });
  c.fails("deposit_match", {
    account_id: loan,
    matches: [
      { transaction_id: first.id, deposit_id: typed },
      { transaction_id: second.id, deposit_id: typed },
    ],
  });
  assert.equal(c.snapshot(), before);
  const r = c.run("deposit_match", {
    account_id: loan,
    always: true,
    matches: [
      { transaction_id: first.id, deposit_id: typed },
      { transaction_id: second.id },
      { transaction_id: back.id },
    ],
  });
  assert.deepEqual([r.deposited, c.balance(loan), c.spent(), c.earned()], [5900, 5900, 20, 0]);
  assert.deepEqual(
    c.run("investment_get", { account_id: loan }).deposits.map((d: any) => [d.date, d.amount, d.account]),
    [
      ["2026-01-11", 3000, "Chequing"],
      ["2026-02-13", 3000, "Chequing"],
      ["2026-03-01", -100, "Chequing"],
    ],
  );
  c.fails("deposit_match", { account_id: loan, matches: [{ transaction_id: second.id }] });
  // The rule files the next one by itself.
  assert.equal(
    c.load(chq, "2026-04-01,[CW]INTERAC ETRNSFR SENT BEN SMITH 20260910437D559E,-500.00").filed_automatically,
    1,
  );
  assert.equal(c.balance(loan), 6400);
  // Unmatching keeps a typed deposit, and drops one that only came from the bank.
  c.run("deposit_unmatch", { account_id: loan, transaction_id: first.id });
  c.run("deposit_unmatch", { account_id: loan, transaction_id: second.id });
  assert.deepEqual([c.balance(loan), c.run("status").inbox_waiting], [3400, 3]);
  c.fails("deposit_unmatch", { account_id: loan, transaction_id: second.id });
});

test("e-transfers with no name are only likely when the amount fits, and never become a rule", (t) => {
  const c = open(t),
    a = c.account("Chequing", "chequing"),
    ben = c.account("Ben Loan", "investment");
  c.load(
    a,
    "2026-01-05,INTERAC e-Transfer Sent,-3000.00\n2026-01-06,INTERAC e-Transfer Sent,-3000.00\n2026-01-07,INTERAC e-Transfer Sent,-60.00",
  );
  const list = () =>
    c.run("deposit_candidates", { account_id: ben }).transactions.map((x: any) => [x.amount, x.likely]);
  assert.deepEqual(list(), [
    [-60, false],
    [-3000, false],
    [-3000, false],
  ]);
  const [, , first] = c.run("deposit_candidates", { account_id: ben }).transactions;
  assert.deepEqual(
    c.run("deposit_match", { account_id: ben, always: true, matches: [{ transaction_id: first.id }] }).rules,
    [],
  );
  assert.deepEqual(list(), [
    [-3000, true],
    [-60, false],
  ]);
});
