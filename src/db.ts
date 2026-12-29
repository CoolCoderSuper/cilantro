// Storage, the change log, and undo.
//
// Every write runs inside one transaction tagged with a batch. Triggers record the
// before and after of each row, so any command can be undone without custom code.
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { seedCategories } from "./categories.ts";
import { startDashboard } from "./reports.ts";
import { SCHEMA } from "./schema.ts";

/** Goes up when the tables change, so an older file is refused instead of misread. */
const VERSION = 1;
/** Every table undo covers. Prices aren't here, because nobody typed them. */
export const TRACKED = [
  "accounts",
  "categories",
  "merchants",
  "bills",
  "transactions",
  "splits",
  "rules",
  "valuations",
  "formulas",
  "loans",
  "loan_terms",
  "fx_rates",
  "saved_reports",
  "dashboard",
  "holdings",
  "trades",
  "settings",
];

type Row = Record<string, any>;
type Named = Record<string, unknown>;
const clean = (v: unknown) =>
  (v === undefined ? null : typeof v === "boolean" ? Number(v) : v) as string | number | null;

export class Db {
  readonly path: string;
  private conn: DatabaseSync;
  private statements = new Map<string, StatementSync>();

  constructor(path: string) {
    this.path = path;
    mkdirSync(dirname(path), { recursive: true });
    this.conn = new DatabaseSync(path, { timeout: 5000 });
    this.exec(
      "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA cache_size = -65536",
    );
    // Immediate, so two processes starting together can't both create the tables.
    this.transaction(() => {
      const version = this.value("PRAGMA user_version");
      if (version === VERSION) return;
      if (version) throw new Error("this file doesn't match this version of Cilantro");
      this.exec(SCHEMA);
      for (const t of TRACKED) this.exec(this.triggers(t));
      seedCategories(this);
      startDashboard(this);
      this.exec(`PRAGMA user_version = ${VERSION}`);
    });
  }

  close() {
    this.statements.clear();
    this.conn.close();
  }
  exec(sql: string) {
    this.conn.exec(sql);
  }

  private call<T>(sql: string, args: unknown[], how: "get" | "all" | "run"): T {
    let s = this.statements.get(sql);
    if (!s) {
      s = this.conn.prepare(sql);
      if (this.statements.size > 300) this.statements.clear();
      this.statements.set(sql, s);
    }
    const [first] = args;
    const list =
      first !== null && typeof first === "object"
        ? [Object.fromEntries(Object.entries(first as Named).map(([k, v]) => [k, clean(v)]))]
        : args.map(clean);
    return s[how](...(list as any[])) as T;
  }
  get(sql: string, ...args: unknown[]) {
    return this.call<Row | undefined>(sql, args, "get");
  }
  all(sql: string, ...args: unknown[]) {
    return this.call<Row[]>(sql, args, "all");
  }
  /** Returns how many rows changed. */
  run(sql: string, ...args: unknown[]) {
    return Number(this.call<{ changes: number | bigint }>(sql, args, "run").changes);
  }
  insert(sql: string, ...args: unknown[]) {
    return Number(this.call<{ lastInsertRowid: number | bigint }>(sql, args, "run").lastInsertRowid);
  }
  /** The first column of the first row. */
  value(sql: string, ...args: unknown[]): any {
    const r = this.get(sql, ...args);
    return r === undefined ? undefined : Object.values(r)[0];
  }

  transaction<T>(f: () => T): T {
    this.exec("BEGIN IMMEDIATE");
    try {
      const out = f();
      this.exec("COMMIT");
      return out;
    } catch (e) {
      try {
        this.exec("ROLLBACK");
      } catch {
        /* SQLite already rolled back */
      }
      throw friendly(e);
    }
  }

  /** Runs f as one undoable batch. The result gains a change_id when rows changed. */
  write(actor: string, command: string, f: () => Row): Row {
    return this.transaction(() => this.batch(actor, command, f));
  }

  private batch(actor: string, command: string, f: () => Row): Row {
    const batch = this.insert(
      "INSERT INTO batches(at, actor, command) VALUES(strftime('%Y-%m-%dT%H:%M:%SZ','now'), ?, ?)",
      actor,
      command,
    );
    this.run("UPDATE ctx SET batch_id = ?", batch);
    const out = f();
    this.run("UPDATE ctx SET batch_id = NULL");
    if (!this.value("SELECT EXISTS(SELECT 1 FROM change_rows WHERE batch_id = ?)", batch)) {
      this.run("DELETE FROM batches WHERE id = ?", batch);
      return out;
    }
    this.run("UPDATE batches SET summary = ? WHERE id = ?", out.summary ?? command, batch);
    return { ...out, change_id: batch };
  }

  private columns(table: string): string[] {
    return this.all("SELECT name FROM pragma_table_info(?) ORDER BY cid", table).map((r) => r.name);
  }
  private rowJson(table: string, prefix = "") {
    return `json_object(${this.columns(table)
      .map((c) => `'${c}',${prefix}${c}`)
      .join(",")})`;
  }
  private triggers(t: string) {
    const old = this.rowJson(t, "OLD."),
      now = this.rowJson(t, "NEW."),
      batch = "(SELECT batch_id FROM ctx WHERE id = 1)";
    const log = `INSERT INTO change_rows(batch_id, tbl, row_id, op, old, new) VALUES(${batch}, '${t}',`;
    return `CREATE TRIGGER log_${t}_i AFTER INSERT ON ${t} WHEN ${batch} IS NOT NULL BEGIN ${log} NEW.id, 'insert', NULL, ${now}); END;
      CREATE TRIGGER log_${t}_u AFTER UPDATE ON ${t} WHEN ${batch} IS NOT NULL AND ${old} <> ${now} BEGIN ${log} NEW.id, 'update', ${old}, ${now}); END;
      CREATE TRIGGER log_${t}_d AFTER DELETE ON ${t} WHEN ${batch} IS NOT NULL BEGIN ${log} OLD.id, 'delete', ${old}, NULL); END;`;
  }

  /** Reverses one batch. Refuses if any of its rows changed since. */
  undo(batch: number) {
    const b = this.get("SELECT summary, undone_by, undoes FROM batches WHERE id = ?", batch);
    if (!b) throw new Error(`there is no change ${batch}`);
    if (b.undone_by) throw new Error(`change ${batch} was already undone`);
    this.exec("PRAGMA defer_foreign_keys = ON");
    const rows = this.all(
      "SELECT tbl, row_id, op, old, new FROM change_rows WHERE batch_id = ? ORDER BY id DESC",
      batch,
    );
    for (const r of rows) {
      // Table names come from our own triggers, never from input.
      const cols = this.columns(r.tbl);
      const current = this.value(`SELECT ${this.rowJson(r.tbl)} FROM ${r.tbl} WHERE id = ?`, r.row_id) ?? null;
      if (current !== r.new) {
        const later = this.all(
          `SELECT DISTINCT b.id FROM change_rows c JOIN batches b ON b.id = c.batch_id
           WHERE c.tbl = ? AND c.row_id = ? AND b.id > ? AND b.undone_by IS NULL AND b.command <> 'undo' ORDER BY b.id DESC`,
          r.tbl,
          r.row_id,
          batch,
        );
        throw new Error(
          `later changes touched the same records, so change ${batch} can't be undone on its own. Undo these first: ${later.map((x) => x.id).join(", ") || "unknown"}`,
        );
      }
      const from = (c: string) => `json_extract($old,'$.${c}')`;
      if (r.op === "insert") this.run(`DELETE FROM ${r.tbl} WHERE id = ?`, r.row_id);
      else if (r.op === "update")
        this.run(`UPDATE ${r.tbl} SET ${cols.map((c) => `${c} = ${from(c)}`).join(",")} WHERE id = $id`, {
          old: r.old,
          id: r.row_id,
        });
      else this.run(`INSERT INTO ${r.tbl}(${cols.join(",")}) VALUES(${cols.map(from).join(",")})`, { old: r.old });
    }
    const here = this.value("SELECT batch_id FROM ctx");
    this.run("UPDATE batches SET undone_by = ? WHERE id = ?", here, batch);
    // Undoing an undo is a redo, so the original counts as applied again.
    if (b.undoes) this.run("UPDATE batches SET undone_by = NULL WHERE id = ?", b.undoes);
    this.run("UPDATE batches SET undoes = ? WHERE id = ?", batch, here);
    return { summary: `Undid: ${b.summary}`, undone: batch, rows: rows.length };
  }
}

/** SQLite's constraint text means nothing to a person or an agent. */
function friendly(e: unknown): Error {
  const text = e instanceof Error ? e.message : String(e);
  if (text.includes("FOREIGN KEY")) return new Error("something else still depends on this, so nothing was changed");
  const clash = /UNIQUE constraint failed: (.*)/.exec(text);
  if (clash)
    return new Error(`there is already one with that ${clash[1].replace(/\w+\./g, "").replace(/, /g, " and ")}`);
  return e instanceof Error ? e : new Error(text);
}
