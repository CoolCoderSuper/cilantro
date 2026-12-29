import assert from "node:assert/strict";
import { test } from "node:test";
import { rhythm } from "../src/bills.ts";
import { addMonths, today } from "../src/util.ts";
import { ago, open } from "./helpers.ts";

test("two weeks is not twice a month", () => {
  const cadence = (...dates: string[]) => rhythm(dates.map((date) => ({ date, amount: 318462 })))?.cadence;
  assert.equal(cadence("2026-01-02", "2026-01-16", "2026-01-30", "2026-02-13", "2026-02-27"), "biweekly");
  assert.equal(
    cadence("2026-01-15", "2026-01-30", "2026-02-13", "2026-02-27", "2026-03-13", "2026-03-31", "2026-04-15"),
    "semimonthly",
  );
  assert.equal(cadence("2026-01-15", "2026-01-28", "2026-02-15", "2026-02-28", "2026-03-15"), "semimonthly");
  assert.equal(cadence("2026-01-15", "2026-01-19", "2026-02-25", "2026-02-28"), undefined);
});

test("bills are found once, then tracked, and dismissals stick", (t) => {
  const c = open(t),
    a = c.account("Chequing", "chequing"),
    rows: string[] = [];
  for (let m = 1; m <= 6; m++)
    rows.push(`${addMonths(today(), -m)},HYDRO ONE,-${90 + m}.10`, `${addMonths(today(), -m)},GYM CLUB,-40.00`);
  for (let w = 0; w < 12; w++) rows.push(`${ago(w * 7)},TIM HORTONS #${100 + w},-${3 + (w % 5)}.25`);
  c.load(a, rows.join("\n"));
  const found = c.run("bill_candidates").candidates;
  assert.deepEqual(found.map((x: any) => x.name).sort(), ["Gym Club", "Hydro One"], "weekly coffee is not a bill");
  const hydro = found.find((x: any) => x.name === "Hydro One"),
    gym = found.find((x: any) => x.name === "Gym Club");
  assert.deepEqual([hydro.cadence, hydro.times_seen], ["monthly", 6]);
  const bill = c.run("bill_save", {
    name: "Hydro",
    merchant_id: hydro.merchant_id,
    amount: hydro.amount,
    cadence: "monthly",
    next_due: today(),
  });
  assert.equal(c.run("bill_list").bills[0].state, "due_soon");
  assert.equal(c.run("transaction_search", { bill_id: bill.id }).total, 6);
  c.run("not_a_bill", { merchant_id: gym.merchant_id });
  assert.equal(c.run("bill_candidates").candidates.length, 0);
  c.load(a, `${today()},HYDRO ONE,-120.00`);
  const [b] = c.run("bill_list").bills;
  assert.deepEqual([b.last_amount, b.amount_changed, b.state], [-120, true, "upcoming"]);
});

test("payments the bank marks as recurring become bills, and pay can vary", (t) => {
  const c = open(t),
    a = c.account("Chequing", "chequing"),
    stamp = (d: string) =>
      new Date(`${d}T12:00`)
        .toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })
        .replace(/ /g, "")
        .replace("Sept", "Sep")
        .toUpperCase();
  const sub = (d: string, shop: string, amount: number) =>
    `${d},"[OP]RECURRING PYMNT ${stamp(d)}, ${shop} CA",${amount}`;
  c.load(
    a,
    [
      ...[95, 65, 35, 5].map((n) => sub(ago(n), "CURSOR", -95.62)),
      ...[40, 10].map((n) => sub(ago(n), "PATREON", -14.5)),
      sub(ago(20), "SUNO INC.", -157.42),
      ...[2194, 2190, 1643, 2408, 2075].map((pay, i) => `${ago(60 - i * 14)},ACME PAY,${pay}`),
    ].join("\n"),
  );
  assert.deepEqual(
    c
      .run("bill_candidates")
      .candidates.map((x: any) => [x.name, x.kind, x.cadence])
      .sort(),
    [
      ["Acme Pay", "income", "biweekly"],
      ["Cursor", "bill", "monthly"],
      ["Patreon", "bill", "monthly"],
    ],
  );
});
