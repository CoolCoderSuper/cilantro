// The tools agents get.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TOOLS } from "../src/agent/tools.ts";
import { schemaOf } from "../src/arguments.ts";
import { COMMANDS } from "../src/commands.ts";
import { ago, open } from "./helpers.ts";

/** Which tool does the job of each command in the app. */
const DOES: Record<string, string> = {
  account_list: "status",
  account_delete: "delete",
  fx_set: "settings_set",
  category_delete: "delete",
  transaction_delete: "delete",
  transaction_split: "transaction_update",
  transaction_move: "categorize",
  inbox_accept: "categorize",
  suggestion_set: "categorize",
  transfer_candidates: "inbox_list",
  rule_delete: "delete",
  bill_candidates: "bill_list",
  bill_delete: "delete",
  bill_match: "transaction_update",
  import_identify: "import_preview",
  deposit_unmatch: "transfer_unlink",
  formula_delete: "delete",
  valuation_set: "statement_set",
  price_list: "investment_get",
  price_set: "settings_set",
  report_lines: "transaction_search",
  report_delete: "delete",
};

test("agents can do everything the app can", () => {
  const tools = new Set(TOOLS.map((t) => t.name));
  assert.equal(tools.size, TOOLS.length);
  for (const { name } of COMMANDS) assert.ok(tools.has(DOES[name] ?? name), `no tool does the job of ${name}`);
});

test("tool definitions are short and take names", () => {
  let size = 0;
  for (const t of TOOLS) {
    const schema = JSON.stringify(schemaOf(t.args));
    size += schema.length + t.description.length;
    assert.doesNotMatch(schema, /null|9007199254740991|(?<!change)_ids?"/, t.name);
    assert.match(schema, /"additionalProperties":false/, t.name);
  }
  // Every agent reads all of this before it does anything.
  assert.ok(size < 27_000, `${size} characters`);
});

test("names work anywhere, and a wrong one gets a hint", async (t) => {
  const c = open(t);
  c.account("Chequing", "chequing");
  const add = (more: object) =>
    c.ask("transaction_add", { account: "chequing", date: ago(3), amount: -5, payee: "Corner Shop", ...more });
  const { id } = await add({ category: "GROCERIES" });
  const [found] = (await c.ask("transaction_search", { category: "food", account: "Chequing" })).transactions;
  assert.deepEqual(found, {
    id,
    date: ago(3),
    payee: "Corner Shop",
    amount: -5,
    account: "Chequing",
    category: "Groceries",
  });
  assert.equal((await c.ask("transaction_search", { merchant: "corner shop" })).total, 1);
  // An id still works, even as text.
  assert.equal((await c.ask("transaction_search", { category: String(c.category("Groceries")) })).total, 1);
  await assert.rejects(add({ category: "Grocerys" }), /no category called "Grocerys". Did you mean Groceries\?/);
  await assert.rejects(add({ account: "Savings" }), /no account called "Savings". Call status/);
  await assert.rejects(add({ category_id: 3 }), /no category_id. It can take date, .*category/);
  await assert.rejects(c.ask("categorize", { items: [{ grp: "1-out" }] }), /no grp in items.0. It can take group/);
  await assert.rejects(c.ask("status", { x: 1 }), /takes no arguments/);
});

test("the whole inbox can be cleared in one call and one undo", async (t) => {
  const c = open(t),
    chequing = c.account("Chequing", "chequing");
  c.account("Savings", "savings");
  c.load(
    chequing,
    `${ago(9)},ZEBRA ONE,-5\n${ago(8)},ZEBRA ONE,-6\n${ago(7)},ZEBRA ONE,7\n${ago(6)},LION TWO,-8\n${ago(5)},TIGER THREE,-9\n${ago(4)},METRO 123,-10`,
  );
  const before = c.snapshot();
  const inbox = await c.ask("inbox_list");
  const group = (merchant: string, sum: number) =>
    inbox.groups.find((g: any) => g.merchant.toUpperCase().startsWith(merchant) && g.sum === sum);
  // Money in from the same merchant is a group of its own.
  assert.equal(group("ZEBRA", -11).count, 2);
  assert.equal(group("ZEBRA", 7).count, 1);
  assert.equal(group("METRO", -10).suggested, "Groceries");
  const items = [
    { group: group("ZEBRA", -11).group, category: "Restaurants" },
    { group: group("ZEBRA", 7).group, category: "Gifts", unsure: "It could be a refund" },
    { transactions: [group("LION", -8).transactions[0].id], moved_to: "Savings" },
    { group: group("METRO", -10).group },
  ];
  await assert.rejects(c.ask("categorize", { items: [...items, items[0]] }), /in more than one item/);
  await assert.rejects(
    c.ask("categorize", { items: [{ group: group("TIGER", -9).group }] }),
    /no suggestion to accept/,
  );
  await assert.rejects(c.ask("categorize", { items: [{ category: "Gifts" }] }), /needs a group or transactions/);
  assert.equal(c.snapshot(), before);

  const done = await c.ask("categorize", { items });
  assert.equal(done.still_waiting, 2);
  const by = async (category: string) => (await c.ask("transaction_search", { category })).total;
  assert.deepEqual([await by("Restaurants"), await by("Groceries"), await by("Transfer")], [2, 1, 1]);
  const left = (await c.ask("inbox_list")).groups.find((g: any) => g.sum === 7);
  assert.deepEqual([left.suggested, left.reason], ["Gifts", "It could be a refund"]);
  await assert.rejects(c.ask("categorize", { items: [items[0]] }), /nothing in group .* is waiting/);

  await c.ask("undo", { change_id: done.change_id });
  assert.equal(c.snapshot(), before);
});

test("editing, splitting and unlinking", async (t) => {
  const c = open(t),
    chequing = c.account("Chequing", "chequing"),
    fund = c.account("Fund", "investment");
  c.account("Savings", "savings");
  const add = async (amount: number, payee: string, account = "Chequing") =>
    (await c.ask("transaction_add", { account, date: ago(5), amount, payee })).id;
  const one = async (id: number) => (await c.ask("transaction_search", { ids: [id] })).transactions[0];

  const shop = await add(-30, "Big Shop");
  const parts = [
    { amount: -20, category: "Groceries" },
    { amount: -10, moved_to: "Savings", memo: "cash back" },
  ];
  await c.ask("transaction_update", { transaction: shop, parts, payee: "Bigger Shop" });
  assert.deepEqual([(await one(shop)).payee, (await one(shop)).parts], ["Bigger Shop", parts]);

  await c.ask("bill_save", { name: "Phone plan", amount: -40, cadence: "monthly", next_due: ago(5) });
  const phone = await add(-40, "Telco");
  await c.ask("transaction_update", { transaction: phone, bill: "phone plan" });
  assert.equal((await one(phone)).bill, "Phone plan");
  await c.ask("transaction_update", { transaction: phone, bill: "none" });
  assert.equal((await one(phone)).bill, undefined);

  // Two ordinary accounts: both sides go back to the inbox.
  const sides = [await add(-50, "Move"), await add(50, "Move", "Savings")];
  await c.ask("transfer_link", { transactions: sides });
  assert.equal((await one(sides[0])).transfer_with, "Savings");
  await c.ask("transfer_unlink", { transaction: sides[1] });
  assert.ok((await one(sides[0])).waiting && (await one(sides[1])).waiting);

  // An investment keeps a deposit typed in by hand, whichever side is named.
  const typed = (await c.ask("deposit_add", { account: "fund", date: ago(4), amount: 60 })).id;
  const bank = await add(-60, "To fund");
  const { transactions } = await c.ask("deposit_candidates", { account: "Fund", text: "To fund" });
  assert.deepEqual(transactions[0].same_as, [{ deposit: typed, date: ago(4) }]);
  await c.ask("deposit_match", { account: "Fund", matches: [{ transaction: bank, deposit: typed }] });
  await c.ask("transfer_unlink", { transaction: typed });
  assert.ok((await one(bank)).waiting && !(await one(typed)).waiting);
  await c.ask("categorize", { items: [{ transactions: [bank], moved_to: "Fund" }] });
  assert.equal(c.balance(fund), 120);
  await c.ask("transfer_unlink", { transaction: bank });
  assert.equal(c.balance(fund), 60);
  assert.ok(c.balance(chequing));
});

test("one delete tool for everything, and undo brings it back", async (t) => {
  const c = open(t);
  c.account("Chequing", "chequing");
  c.account("Empty", "cash");
  c.account("Fund", "investment");
  const tx = (await c.ask("transaction_add", { account: "Chequing", date: ago(5), amount: -5, payee: "Shop" })).id;
  await c.ask("transaction_update", { transaction: tx, category: "Pets" });
  const rule = (await c.ask("rule_save", { contains: "VET CLINIC", category: "Pets" })).id;
  await c.ask("bill_save", { name: "Gym", amount: -40, cadence: "monthly", next_due: ago(-5) });
  await c.ask("report_save", { name: "Mine", spec: { show: "out", by: "category", every: "month" } });
  await c.ask("deposit_add", { account: "Fund", date: ago(9), amount: 100 });
  await c.ask("formula_save", { account: "Fund", mode: "per_deposit", formula: "deposit * 2" });
  await c.ask("statement_set", { account: "Fund", date: ago(2), value: 205 });
  assert.equal((await c.ask("investment_get", { account: "Fund" })).statements[0].drift, 5);

  await assert.rejects(c.ask("delete", { what: "category", which: ["Pets"] }), /used 2 times. Choose another/);
  await assert.rejects(c.ask("delete", { what: "transaction", which: ["Shop"] }), /needs its id, not "Shop"/);
  await assert.rejects(c.ask("delete", { what: "statement", which: ["Fund"], date: ago(3) }), /no statement for/);
  for (const a of [
    { what: "category", which: ["Pets"], move_to: "Gifts" },
    { what: "rule", which: [rule] },
    { what: "bill", which: ["Gym"] },
    { what: "report", which: ["mine"] },
    { what: "formula", which: ["Fund"] },
    { what: "statement", which: ["Fund"], date: ago(2) },
    { what: "account", which: ["Empty"] },
    { what: "transaction", which: [tx] },
  ]) {
    const before = c.snapshot();
    const { change_id } = await c.ask("delete", a);
    assert.notEqual(c.snapshot(), before, a.what);
    await c.ask("undo", { change_id });
    assert.equal(c.snapshot(), before, a.what);
  }
});

test("imports work out the account when they can, and ask when they can't", async (t) => {
  const c = open(t);
  c.account("Chequing", "chequing");
  c.account("Savings", "savings");
  const content = `Date,Description,Amount\n${ago(3)},SHOP,-5.00`;
  await assert.rejects(c.ask("import_preview", { content }), /a bank file. Say which account it's for: .*Chequing/);
  const file = { content, account: "savings" };
  assert.deepEqual(
    [(await c.ask("import_preview", file)).account, (await c.ask("import_commit", file)).imported],
    ["Savings", 1],
  );
});

test("a formula can be tried with money going in every month", async (t) => {
  const c = open(t);
  const a = { mode: "monthly", formula: "balance * (1 + rate / 12)", params: { rate: 0.06 }, months: 120 };
  const last = (await c.ask("formula_preview", { ...a, monthly_deposit: 250 })).points.at(-1);
  assert.equal(last.deposited, 30_000);
  assert.ok(Math.abs(last.value - 41_000) < 250, `${last.value}`);
  await assert.rejects(
    c.ask("formula_preview", { ...a, monthly_deposit: 250, deposits: [] }),
    /give account, deposits/,
  );
});

test("reports go by name", async (t) => {
  const c = open(t);
  c.account("Chequing", "chequing", 100);
  for (const [amount, category] of [
    [-30, "Groceries"],
    [-20, "Fuel"],
    [500, "Salary"],
  ])
    await c.ask("transaction_add", { account: "Chequing", date: ago(0), amount, payee: `Shop ${category}`, category });
  const table = await c.ask("report_table", { every: "total", limit: 1 });
  assert.deepEqual(
    [table.money_in, table.money_out, table.rows_total, table.rows[0].name],
    [[500], [50], 2, "Groceries"],
  );
  assert.equal((await c.ask("report_run", { report: "Net worth" })).net, 550);
  assert.equal((await c.ask("report_run", { report: "spending_by_shop" })).rows[0].name, "Shop Groceries");
  await assert.rejects(c.ask("report_run", { report: "Networth" }), /Did you mean Net worth\?/);
  await c.ask("report_save", {
    name: "By month",
    sql: "SELECT month, sum(amount) AS n FROM v_transactions GROUP BY 1",
  });
  assert.deepEqual((await c.ask("report_run", { report: "by month" })).rows[0][1], 450);
  await c.ask("dashboard_set", { reports: ["By month", "Net worth"] });
  assert.deepEqual((await c.ask("report_list")).dashboard, ["By month", "Net worth"]);
  assert.equal((await c.ask("status")).net_worth_cad, 550);
});
