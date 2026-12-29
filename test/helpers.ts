import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { runTool } from "../src/agent/tools.ts";
import { execute } from "../src/commands.ts";
import { Db, TRACKED } from "../src/db.ts";
import { addDays, today } from "../src/util.ts";

export const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.005, `${a} is not ${b}`);
export const ago = (days: number) => addDays(today(), -days);

/** An empty Cilantro of its own, thrown away after the test. */
export function open(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "cilantro-test-")),
    db = new Db(join(dir, "t.db"));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, maxRetries: 20, retryDelay: 50 });
  });
  const run = (name: string, args: object = {}) => execute(db, "you", name, args);
  const total = (k: string) =>
    Math.round(
      run("report_table", { from: "2020-01-01", every: "year" })[k].reduce((n: number, v: number) => n + v, 0) * 100,
    ) / 100;
  return {
    dir,
    run,
    /** Uses a tool the way an agent does. */
    ask: (name: string, args: object = {}) => runTool(db, "Agent", name, args) as Promise<any>,
    fails: (name: string, args: object) => {
      try {
        run(name, args);
      } catch (e) {
        return (e as Error).message;
      }
      return assert.fail(`${name} should have failed`);
    },
    account: (name: string, kind: string, opening_balance = 0): number =>
      run("account_save", { name, kind, opening_balance, opening_date: "2020-01-01" }).id,
    category: (name: string): number => run("category_list").categories.find((c: any) => c.name === name).id,
    balance: (id: number): number => run("account_list").accounts.find((a: any) => a.id === id).balance,
    load: (account_id: number, rows: string) =>
      run("import_commit", { account_id, content: `Date,Description,Amount\n${rows}` }),
    snapshot: () => JSON.stringify(TRACKED.map((n) => db.all(`SELECT * FROM ${n} ORDER BY id`))),
    spent: () => total("money_out"),
    earned: () => total("money_in"),
  };
}
