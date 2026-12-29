// What needs attention, and everything that changed.
import { z } from "zod";
import { billList } from "./bills.ts";
import type { Db } from "./db.ts";
import { type In, args, id, opt, today } from "./util.ts";

export function status(db: Db) {
  const { bills } = billList(db, {});
  const pick = (state: string) =>
    bills.filter((b) => b.state === state).map(({ id, name, amount, next_due }) => ({ id, name, amount, next_due }));
  return {
    today: today(),
    ...db.get(
      `SELECT (SELECT count(*) FROM accounts WHERE closed = 0) AS accounts, (SELECT count(*) FROM transactions) AS transactions,
         (SELECT count(*) FROM transactions WHERE reviewed = 0) AS inbox_waiting, (SELECT max(id) FROM batches) AS last_change_id`,
    ),
    bills_late: pick("late"),
    bills_due_soon: pick("due_soon"),
    file: db.path,
  };
}

export const History = args({
  after: opt(id(), "Only changes newer than this id. Use it to see what happened since you last looked."),
  before: opt(id(), "Only changes older than this id, for paging back."),
  limit: opt(z.number().int().min(1).max(100_000), "Defaults to 50."),
});
export const historyList = (db: Db, a: In<typeof History>) => ({
  changes: db.all(
    `SELECT id, at, actor, command, summary, undoes, undone_by, (SELECT count(*) FROM change_rows r WHERE r.batch_id = b.id) AS rows
     FROM batches b WHERE id > ? AND id < ? ORDER BY id DESC LIMIT ?`,
    a.after ?? 0,
    a.before ?? Number.MAX_SAFE_INTEGER,
    a.limit ?? 50,
  ),
});

export const Undo = args({ change_id: id().describe("Id from history_list, or the change_id a change returned.") });
export const undo = (db: Db, a: In<typeof Undo>) => db.undo(a.change_id);
