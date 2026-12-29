import assert from "node:assert/strict";
import { test } from "node:test";
import { open } from "./helpers.ts";

test("one decision clears a group and teaches the next import", (t) => {
  const c = open(t),
    a = c.account("Visa", "credit");
  c.load(
    a,
    "2026-01-05,ZORBLATT #11,-5.00\n2026-01-06,ZORBLATT #22,-6.00\n2026-01-07,ZORBLATT #33 TORONTO ON,-7.00\n2026-01-08,NETFLIX.COM,-20.99",
  );
  const inbox = c.run("inbox_list"),
    hobbies = c.category("Hobbies");
  assert.deepEqual([inbox.waiting, inbox.groups[0].count, inbox.groups[1].suggested], [4, 3, "Subscriptions"]);
  c.run("categorize", { transaction_ids: inbox.groups[0].transaction_ids, category_id: hobbies });
  assert.equal(c.load(a, "2026-02-05,ZORBLATT #99,-9.00").filed_automatically, 1);
  const s = c.run("transaction_search", { categories: { ids: [c.category("Fun")] } });
  assert.deepEqual([s.total, s.sum], [4, -27]);
});

test("what Cilantro learned is listed, and matches what an import does", (t) => {
  const c = open(t),
    a = c.account("Visa", "credit"),
    hobbies = c.category("Hobbies"),
    rows = (n: number) =>
      Array.from({ length: n }, (_, i) => `2026-01-0${i + 1},ZORBLATT #${i + 10},-${i + 5}.00`).join("\n");
  const learned = () => c.run("rule_list").learned.map((l: any) => [l.merchant, l.category, l.automatic, l.contains]);
  c.load(a, `${rows(3)}\n2026-01-04,QUIBBLE,-3.00`);
  assert.deepEqual(learned(), []);
  const ids = c.run("inbox_list").groups.map((g: any) => g.transaction_ids);
  c.run("categorize", { transaction_ids: ids[0].slice(0, 2), category_id: hobbies });
  assert.deepEqual(learned(), [["Zorblatt", "Hobbies", false, "ZORBLATT"]]);
  c.run("categorize", { transaction_ids: [ids[0][2], ...ids[1]], category_id: hobbies });
  assert.deepEqual(learned(), [
    ["Zorblatt", "Hobbies", true, "ZORBLATT"],
    ["Quibble", "Hobbies", false, "QUIBBLE"],
  ]);
  // A rule takes over from what was learned.
  c.run("rule_save", { contains: "zorblatt", category_id: c.category("Gifts") });
  assert.deepEqual(learned(), [["Quibble", "Hobbies", false, "QUIBBLE"]]);
  c.load(a, "2026-02-05,ZORBLATT #99,-9.00\n2026-02-05,QUIBBLE,-3.00");
  assert.equal(c.run("transaction_search", { categories: { ids: [c.category("Gifts")] } }).total, 1);
  assert.equal(c.run("inbox_list").waiting, 1);
});

test("transactions can be filtered and sorted by column", (t) => {
  const c = open(t),
    a = c.account("Chequing", "chequing"),
    b = c.account("Savings", "savings"),
    hobbies = c.category("Hobbies"),
    gifts = c.category("Gifts");
  c.load(
    a,
    "2026-01-05,Zorblatt,-3000.00\n2026-01-06,qui%bble,-3000.01\n2026-01-07,Quibble,2500.00\n2026-01-08,Apple,-10.00\n2026-01-09,Pear,-400.00",
  );
  c.load(b, "2026-01-10,Zorblatt,-20.00");
  const ids: Record<string, number> = Object.fromEntries(
    c.run("transaction_search").transactions.map((x: any) => [x.amount, x.id]),
  );
  c.run("categorize", { transaction_ids: [ids[-3000]], category_id: hobbies });
  c.run("transaction_split", {
    transaction_id: ids[-10],
    parts: [
      { amount: -4, category_id: gifts },
      { amount: -6, category_id: hobbies },
    ],
  });
  c.run("transaction_move", { transaction_ids: [ids[-400]], account_id: b });
  const find = (x: object) => c.run("transaction_search", x).transactions.map((x: any) => x.amount);
  assert.deepEqual(find({ min: 3000.01 }), [-3000.01]);
  assert.deepEqual(find({ min: 2000, max: 3000, sort: "amount", descending: false }), [2500, -3000]);
  assert.deepEqual(
    [find({ min: 2000, direction: "in" }), find({ min: 2000, direction: "out" })],
    [[2500], [-3000.01, -3000]],
  );
  assert.deepEqual(find({ payee: { how: "contains", text: "BBLE" } }), [2500, -3000.01]);
  assert.deepEqual(
    [
      find({ payee: { how: "is", text: "quibble" } }),
      find({ payee: { how: "contains", text: "i%b" } }),
      find({ payee: { how: "contains", text: "_" } }),
    ],
    [[2500], [-3000.01], []],
  );
  assert.deepEqual(
    [find({ payee: { how: "starts", text: "z" } }), find({ payee: { how: "excludes", text: "b" } })],
    [
      [-20, -3000],
      [-400, -10],
    ],
  );
  assert.deepEqual(
    [find({ accounts: { ids: [b] } }), find({ accounts: { ids: [b], not: true } }).length],
    [[-20, -400], 4],
    "money moved in counts",
  );
  assert.deepEqual(
    [find({ accounts: { ids: [b], exact: true } }), find({ accounts: { ids: [b], exact: true, not: true } }).length],
    [[-20], 5],
  );
  const part = c.run("transaction_search", { categories: { ids: [hobbies] } });
  assert.deepEqual([part.total, part.sum], [2, -3006], "a split counts only its part");
  const fun = { ids: [c.category("Fun")] };
  assert.deepEqual(
    [find({ categories: fun }).length, find({ categories: { ...fun, exact: true } }).length],
    [2, 0],
    "a group includes its categories",
  );
  assert.deepEqual(
    [
      find({ categories: { ids: [0] } }),
      find({ categories: { ids: [-1] } }),
      find({ categories: { ids: [0, -1, gifts] } }).length,
    ],
    [[-20, 2500, -3000.01], [-400], 5],
  );
  assert.deepEqual(find({ categories: { ids: [0, hobbies], not: true } }), [-400]);
  assert.deepEqual(find({ sort: "payee", descending: false }), [-10, -400, -3000.01, 2500, -20, -3000]);
  assert.deepEqual(
    find({ sort: "category", descending: false }).slice(0, 3),
    [-10, -3000, -400],
    "no category goes last",
  );
});

test("a whole group moves to another account as one change", (t) => {
  const c = open(t),
    a = c.account("Chequing", "chequing"),
    b = c.account("Savings", "savings");
  c.load(a, "2026-01-05,ZORBLATT,-5.00\n2026-01-06,ZORBLATT,-6.50\n2026-01-07,ZORBLATT,-7.25");
  const before = c.snapshot(),
    ids = c.run("inbox_list").groups[0].transaction_ids;
  const { change_id } = c.run("transaction_move", { transaction_ids: ids, account_id: b });
  assert.deepEqual([c.balance(a), c.balance(b), c.run("inbox_list").waiting], [-18.75, 18.75, 0]);
  assert.match(c.fails("transaction_move", { transaction_ids: ids, account_id: a }), /account it came from/);
  c.run("undo", { change_id });
  assert.equal(c.snapshot(), before);
});

test("the inbox can describe every transaction in a big group", (t) => {
  const c = open(t),
    a = c.account("Visa", "credit");
  c.load(a, Array.from({ length: 60 }, (_, i) => `2026-01-0${(i % 9) + 1},ZORBLATT,-${i + 1}.00`).join("\n"));
  const n = (args: object) => {
    const [g] = c.run("inbox_list", args).groups;
    return [g.transactions.length, g.transaction_ids.length, g.count];
  };
  assert.deepEqual(
    [n({}), n({ each: 1000 })],
    [
      [25, 60, 60],
      [60, 60, 60],
    ],
  );
});

test("a card payment links as a transfer and isn't spending", (t) => {
  const c = open(t),
    chq = c.account("Chequing", "chequing", 1000),
    visa = c.account("Visa", "credit", -200);
  c.load(chq, "2026-03-01,VISA PAYMENT,-200.00");
  assert.equal(c.load(visa, "2026-03-02,PAYMENT THANK YOU,200.00").filed_automatically, 1);
  assert.deepEqual([c.balance(chq), c.balance(visa), c.spent()], [800, 0, 0]);
  c.run("transfer_unlink", { transaction_id: 1 });
  assert.deepEqual([c.run("status").inbox_waiting, c.spent()], [2, 200]);
});

test("ambiguous transfers are only offered", (t) => {
  const c = open(t),
    a = c.account("A", "chequing"),
    b = c.account("B", "savings");
  c.load(a, "2026-03-01,TRANSFER OUT,-50.00\n2026-03-02,TRANSFER OUT,-50.00");
  assert.equal(c.load(b, "2026-03-02,TRANSFER IN,50.00").filed_automatically, 0);
  assert.equal(c.run("transfer_candidates").candidates.length, 1);
});

test("editing a transaction can file it too, as one change", (t) => {
  const c = open(t),
    a = c.account("Chequing", "chequing"),
    gifts = c.category("Gifts");
  c.load(a, "2026-01-05,ONE,-5.00\n2026-01-06,TWO,-6.00");
  const before = c.snapshot();
  const { change_id } = c.run("transaction_update", { id: 1, amount: -7, memo: "for Sam", category_id: gifts });
  const [tx] = c.run("transaction_search", { categories: { ids: [gifts] } }).transactions;
  assert.deepEqual([tx.id, tx.amount, tx.memo, tx.reviewed], [1, -7, "for Sam", true]);
  c.run("undo", { change_id });
  assert.equal(c.snapshot(), before);
  c.run("transaction_split", { transaction_id: 2, parts: [{ amount: -4, category_id: gifts }, { amount: -2 }] });
  const split = c.snapshot();
  assert.match(c.fails("transaction_update", { id: 2, payee: "Changed", category_id: gifts }), /is split/);
  assert.equal(c.snapshot(), split);
});
