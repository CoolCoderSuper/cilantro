// Runs one SELECT for reports.ts and prints the result. Everything except reading is switched off.
import { readFileSync } from "node:fs";
import { DatabaseSync, constants } from "node:sqlite";

const { path, sql, limit, from, to } = JSON.parse(readFileSync(0, "utf8")) as {
  path: string;
  sql: string;
  limit: number;
  from: string;
  to: string;
};
const cell = (v: unknown) => (v instanceof Uint8Array ? `${v.length} bytes` : typeof v === "bigint" ? Number(v) : v);

const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });

function run() {
  // readOnly alone still allows ATTACH, which could open other files.
  const allowed = [
    constants.SQLITE_SELECT,
    constants.SQLITE_READ,
    constants.SQLITE_RECURSIVE,
    constants.SQLITE_FUNCTION,
  ];
  db.setAuthorizer((action, _, name) =>
    allowed.includes(action) && name !== "load_extension" ? constants.SQLITE_OK : constants.SQLITE_DENY,
  );
  const s = db.prepare(sql);
  s.setReturnArrays(true);
  s.setReadBigInts(true);
  // Only some reports use the dates.
  s.setAllowUnknownNamedParameters(true);
  const columns = s.columns().map((c) => c.name);
  if (!columns.length) return { error: "only SELECT statements are allowed here" };
  const rows: unknown[][] = [];
  for (const r of s.iterate({ from, to }) as Iterable<unknown>) {
    if (rows.length === limit) return { columns, rows, truncated: true };
    rows.push((r as unknown[]).map(cell));
  }
  return { columns, rows, truncated: false };
}

let out: object;
try {
  out = run();
} catch (e) {
  const text = (e as Error).message;
  out = { error: text.includes("not authorized") ? "only SELECT statements are allowed here" : `SQL problem: ${text}` };
}
db.close();
process.stdout.write(`${JSON.stringify(out)}\n`);
