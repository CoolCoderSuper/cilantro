import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addDays, addMonths, monthEnd, today } from "../src/util.ts";
import { near, open } from "./helpers.ts";

test("the dashboard keeps what you put on it, in order", async (t) => {
  const c = open(t),
    save = async (name: string, on_dashboard = false) =>
      (await c.run("report_save", { name, sql: "SELECT 1", chart: "table", on_dashboard })).id;
  const board = () => c.run("report_list").dashboard;
  assert.deepEqual(board(), ["income_and_spending", "in_and_out", "spending_by_shop"]);
  const a = await save("A", true),
    b = await save("B");
  assert.deepEqual(board().slice(3), [a]);
  assert.equal(
    c.run("dashboard_set", { reports: [b, "net_worth", a] }).summary,
    "Put B, Net worth on the dashboard. Took Income and spending, In and out, Spending by shop off the dashboard",
  );
  assert.equal(c.run("dashboard_set", { reports: ["net_worth", b, a] }).summary, "Rearranged the dashboard");
  assert.deepEqual(board(), ["net_worth", b, a]);
  const { change_id } = c.run("report_delete", { id: b });
  assert.deepEqual(board(), ["net_worth", a]);
  c.run("undo", { change_id });
  assert.deepEqual(board(), ["net_worth", b, a], "undo puts it back where it was");
  c.fails("dashboard_set", { reports: [999] });
  c.fails("dashboard_set", { reports: ["nope"] });
  assert.deepEqual(board(), ["net_worth", b, a]);
});

test("report tables add up, and every number opens to its transactions", (t) => {
  const c = open(t),
    a = c.account("Chequing", "chequing"),
    food = c.category("Groceries"),
    fuel = c.category("Fuel"),
    inv = c.account("Loan out", "investment");
  c.load(
    a,
    "2025-01-31,ZORBLATT,-10.00\n2025-02-01,ZORBLATT,-20.00\n2025-02-03,ZORBLATT,5.00\n2025-02-28,ACME PAY,1000.00\n2025-03-02,MYSTERY,-7.50\n2025-03-03,LENT,-500.00",
  );
  const ids = c
    .run("transaction_search")
    .transactions.map((x: any) => x.id)
    .reverse();
  c.run("categorize", { transaction_ids: [ids[1], ids[2]], category_id: food });
  c.run("transaction_split", {
    transaction_id: ids[0],
    parts: [
      { amount: -6, category_id: food },
      { amount: -4, category_id: fuel },
    ],
  });
  c.run("transaction_split", { transaction_id: ids[5], parts: [{ amount: -500, to_account_id: inv }] });
  const range = { from: "2024-06-01", to: "2025-03-31" },
    table = c.run("report_table", range);
  assert.deepEqual(
    table.columns.map((x: any) => x.from),
    ["2025-01-01", "2025-02-01", "2025-03-01"],
    "empty months before the first transaction are left off",
  );
  assert.deepEqual(table.rows, [
    { name: "Groceries", group: "Food", values: [6, 15, 0] },
    { name: "Uncategorized", group: "Uncategorized", values: [0, 0, 7.5] },
    { name: "Fuel", group: "Transport", values: [4, 0, 0] },
  ]);
  assert.deepEqual(
    [table.money_in, table.money_out],
    [
      [0, 1000, 0],
      [10, 15, 7.5],
    ],
  );
  for (const by of ["category", "group", "payee", "account"])
    for (const show of ["out", "in"])
      for (const every of ["week", "month", "year", "total"]) {
        const r = c.run("report_table", { ...range, by, show, every });
        r.columns.forEach((col: any, i: number) => {
          near(
            r.rows.reduce((n: number, x: any) => n + x.values[i], 0),
            r[show === "out" ? "money_out" : "money_in"][i],
          );
          for (const x of r.rows)
            near(
              c.run("report_lines", { ...col, show, by, name: x.name, group: x.group }).sum * (show === "out" ? -1 : 1),
              x.values[i],
            );
        });
      }
  assert.deepEqual(c.run("report_table", { ...range, every: "week" }).columns.slice(4, 6), [
    { from: "2025-01-27", to: "2025-02-02" },
    { from: "2025-02-03", to: "2025-02-09" },
  ]);
  const both = c.run("report_table", { from: "2025-02-01", to: "2025-02-28", compare: true });
  assert.deepEqual([both.columns[1], both.money_out], [{ from: "2025-01-01", to: "2025-01-31" }, [15, 10]]);
  assert.deepEqual(c.run("report_table", { from: "2025-02-03", to: "2025-02-09", compare: true }).columns[1], {
    from: "2025-01-27",
    to: "2025-02-02",
  });
  assert.ok(c.run("report_table", { from: "2025-01-01", to: "9999-12-31", every: "week" }).columns.length < 600);
  // A period still running is compared with the same days of the one before.
  const month = today().slice(0, 7),
    running = c.run("report_table", { from: `${month}-01`, to: monthEnd(today()), compare: true }).columns;
  assert.equal(running[0].to, today());
  assert.deepEqual(running[1], {
    from: addMonths(`${month}-01`, -1),
    to: today() === monthEnd(today()) ? addDays(`${month}-01`, -1) : addMonths(today(), -1),
  });
});

test("saved reports can follow the period, with or without SQL", async (t) => {
  const c = open(t);
  c.load(c.account("Chequing", "chequing"), "2026-01-05,ONE,-5.00\n2026-02-05,TWO,-6.00");
  const sql = await c.run("report_save", {
    name: "S",
    sql: "SELECT payee, amount FROM v_transactions WHERE date BETWEEN :from AND :to ORDER BY date",
    chart: "bar",
  });
  const spec = await c.run("report_save", {
      name: "T",
      spec: { show: "out", by: "payee", every: "month", only: "Two" },
    }),
    feb = { from: "2026-02-01", to: "2026-02-28" };
  assert.deepEqual(
    [(await c.run("report_run", { id: sql.id })).rows.length, (await c.run("report_run", { id: sql.id, ...feb })).rows],
    [2, [["Two", -6]]],
  );
  assert.deepEqual(
    [c.run("report_run", { id: spec.id, to: "2026-02-28" }).rows, c.run("report_run", { id: spec.id, ...feb }).rows],
    [
      [
        ["2026-01-01", 0],
        ["2026-02-01", 6],
      ],
      [["2026-02-01", 6]],
    ],
  );
  assert.deepEqual(
    c.run("report_list").reports.map((r: any) => [r.name, r.sql === null, r.follows_period]),
    [
      ["S", false, true],
      ["T", true, true],
    ],
  );
  await assert.rejects(c.run("report_save", { name: "Neither" }), /either sql or a spec/);
});

test("queries can only read, and long ones are stopped", async (t) => {
  const c = open(t),
    fails = (sql: string) => assert.rejects(c.run("query", { sql }), sql);
  c.load(c.account("Chequing", "chequing"), "2026-01-05,ONE,-5.00");
  assert.deepEqual((await c.run("query", { sql: "SELECT payee, amount FROM v_transactions" })).rows, [["One", -5]]);
  const other = join(c.dir, "other.db");
  await Promise.all(
    [
      "DELETE FROM transactions",
      "UPDATE accounts SET name = 'x'",
      "DROP TABLE splits",
      "PRAGMA user_version = 5",
      `ATTACH '${other}' AS o`,
      "SELECT load_extension('x')",
      "VACUUM",
      "",
      "not sql",
    ].map(fails),
  );
  assert.ok(!existsSync(other));
  assert.equal(c.run("transaction_search").total, 1);
  // A stuck query must not hold up the others.
  const stuck = assert.rejects(
    c.run("query", { sql: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT count(*) FROM n" }),
    /5 seconds/,
  );
  const began = Date.now(),
    many = await Promise.all(Array.from({ length: 12 }, (_, i) => c.run("query", { sql: `SELECT ${i}` })));
  assert.deepEqual(
    many.map((r) => r.rows[0][0]),
    Array.from({ length: 12 }, (_, i) => i),
  );
  assert.ok(Date.now() - began < 4500);
  await stuck;
  const r = await c.run("report_save", {
    name: "By month",
    sql: "SELECT month, sum(amount) FROM v_transactions GROUP BY 1",
    chart: "bar",
  });
  assert.deepEqual((await c.run("report_run", { id: r.id })).rows, [["2026-01", -5]]);
  await assert.rejects(c.run("report_save", { name: "Broken", sql: "SELECT nope", chart: "table" }), /nope/);
  assert.equal(c.run("report_list").reports.length, 1);
});

test("net worth leaves out currencies with no rate", (t) => {
  const c = open(t);
  c.account("Chequing", "chequing", 1000);
  c.run("account_save", {
    name: "US",
    kind: "savings",
    currency: "usd",
    opening_balance: 100,
    opening_date: "2020-01-01",
  });
  const n = c.run("report_net_worth");
  assert.deepEqual([n.net, n.left_out_no_rate], [1000, ["US (USD)"]]);
  assert.deepEqual(
    c.run("report_net_worth", { from: "2019-01-01", to: "2020-03-15" }).points.map((p: any) => p.date),
    ["2020-01-31", "2020-02-29", "2020-03-15"],
  );
  c.run("fx_set", { currency: "USD", cad: 1.4 });
  assert.equal(c.run("report_net_worth").net, 1140);
});
