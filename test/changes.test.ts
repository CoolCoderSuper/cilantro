import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { join, normalize } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { COMMANDS } from "../src/commands.ts";
import { open } from "./helpers.ts";

test("undo restores everything, redo works, and undo refuses when something depends on it", (t) => {
  const c = open(t),
    a = c.account("Chequing", "chequing"),
    before = c.snapshot();
  const { change_id } = c.load(a, "2026-01-05,ONE,-5.00\n2026-01-06,TWO,-6.00"),
    after = c.snapshot();
  const u = c.run("undo", { change_id });
  assert.equal(c.snapshot(), before);
  c.run("undo", { change_id: u.change_id });
  assert.equal(c.snapshot(), after);
  const filed = c.run("categorize", { transaction_ids: [1], category_id: c.category("Gifts") }),
    now = c.snapshot();
  assert.match(c.fails("undo", { change_id }), new RegExp(`: ${filed.change_id}`));
  assert.equal(c.snapshot(), now);
  c.run("undo", { change_id: filed.change_id });
  c.run("undo", { change_id });
  assert.equal(c.snapshot(), before);
  // Undoing an account must never take its transactions with it.
  const x = c.run("account_save", { name: "X", kind: "cash" });
  c.run("transaction_add", { account_id: x.id, date: "2026-01-01", amount: -5, payee: "Shop" });
  c.fails("undo", { change_id: x.change_id });
  assert.equal(c.run("transaction_search").total, 1);
});

test("a failed command changes nothing", (t) => {
  const c = open(t),
    a = c.account("Chequing", "chequing"),
    food = c.category("Food");
  c.load(a, "2026-01-05,ONE,-5.00");
  const before = c.snapshot();
  c.fails("categorize", { transaction_ids: [1, 999], category_id: food });
  c.fails("transaction_split", { transaction_id: 1, parts: [{ amount: -4, category_id: food }] });
  c.fails("transaction_split", { transaction_id: 1, parts: [{ amount: -5, to_account_id: a }] });
  assert.match(c.fails("account_save", { name: "Chequing", kind: "cash" }), /already one with that name/);
  c.fails("account_delete", { id: a });
  c.fails("transaction_search", { txt: "typo" });
  c.fails("transaction_search", { from: "2026-02-31" });
  assert.equal(c.snapshot(), before);
});

test("every command has a usable schema", () => {
  for (const c of COMMANDS) assert.equal(z.toJSONSchema(c.args, { io: "input" }).type, "object", c.name);
  assert.equal(new Set(COMMANDS.map((c) => c.name)).size, COMMANDS.length);
});

test("no file imports itself through others", () => {
  const files = globSync(["src/**/*.ts", "ui/src/**/*.{ts,tsx}"]);
  const imports = new Map(
    files.map((file) => {
      const names = [
        ...readFileSync(file, "utf8").matchAll(/^(?:import|export) (?!type )[^;]*? from "(\.[^"]+)"/gm),
      ].map((m) => join(file, "..", m[1]));
      return [normalize(file), names.map((n) => files.find((f) => [n, `${n}.ts`, `${n}.tsx`].includes(normalize(f)))!)];
    }),
  );
  const reach = (from: string, seen = new Set<string>()) => {
    for (const next of imports.get(from) ?? []) if (!seen.has(next)) reach(next, seen.add(next));
    return seen;
  };
  assert.ok([...imports.values()].flat().length > 50, "the imports were found");
  assert.deepEqual(
    [...imports.keys()].filter((file) => reach(file).has(file)),
    [],
  );
});
