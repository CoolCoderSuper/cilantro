// Spending and income tables, net worth, free-form SQL, and saved reports.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Db } from "./db.ts";
import { worth } from "./accounts.ts";
import { book } from "./holdings.ts";
import {
  type Id,
  type In,
  addDays,
  addMonths,
  args,
  date,
  daysBetween,
  exists,
  id,
  monthEnd,
  nameOf,
  onDay,
  opt,
  round2,
  today,
  wholeMonths,
} from "./util.ts";

// Uncategorized money still counts, by its sign.
const IN = "(kind = 'income' OR kind = 'uncategorized' AND amount > 0)";
const OUT = "(kind = 'expense' OR kind = 'uncategorized' AND amount < 0)";

export const NetWorth = args({
  months: opt(z.number().int().min(1).max(600), "How many months back to go. Defaults to 12."),
  from: opt(date(), "Use from and to instead of months for a set period. Starts no earlier than your data."),
  to: opt(date()),
});
export function reportNetWorth(db: Db, a: In<typeof NetWorth>) {
  const accounts = db.all(
    `SELECT a.id, a.name, a.kind, a.currency, CASE WHEN a.currency = 'CAD' THEN 1.0 ELSE f.cad END AS fx
     FROM accounts a LEFT JOIN fx_rates f ON f.currency = a.currency`,
  );
  const now = today(),
    last = a.to && a.to < now ? a.to : now,
    points = [];
  let from = addMonths(now, -(a.months ?? 12));
  if (a.from) {
    const first =
      db.value(
        "SELECT min(d) FROM (SELECT min(date) AS d FROM transactions UNION ALL SELECT min(opening_date) FROM accounts)",
      ) ?? now;
    from = [a.from > first ? a.from : first, last].sort()[0];
  }
  // Month ends, then the last day.
  const dates = [];
  for (let on = monthEnd(from); on < last; on = monthEnd(addDays(on, 1))) dates.push(on);
  const books = new Map(accounts.map((x) => [x.id, x.kind === "investment" ? book(db, x.id) : null]));
  for (const on of [...dates, last]) {
    let assets = 0,
      debts = 0;
    for (const x of accounts) {
      if (x.fx === null) continue;
      const v = (worth(db, x.id, x.kind, on, books.get(x.id)) / 100) * x.fx;
      if (v >= 0) assets += v;
      else debts -= v;
    }
    points.push({ date: on, assets: round2(assets), debts: round2(debts), net: round2(assets - debts) });
  }
  const { net, assets, debts } = points.at(-1)!;
  return {
    net,
    assets,
    debts,
    points,
    left_out_no_rate: accounts.filter((x) => x.fx === null).map((x) => `${x.name} (${x.currency})`),
  };
}

// ---------- SQL ----------

export const Query = args({
  sql: z.string(),
  limit: opt(z.number().int().min(1).max(5000), "Defaults to 500, at most 5000."),
  from: opt(date(), "What :from stands for in the SQL. Every date if left out."),
  to: opt(date(), "What :to stands for in the SQL."),
});
export const query = (db: Db, a: In<typeof Query>) => runSql(db.path, a.sql, a.limit ?? 500, a);

interface Table {
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
}

const waiting: (() => void)[] = [];
let running = 0;

/** Runs in its own process, because a running SQLite query can only be stopped by ending the process.
 *  Never use spawnSync here: on Windows it sometimes never returns, which freezes the whole window. */
async function runSql(
  path: string,
  sql: string,
  limit: number,
  dates: { from?: string | null; to?: string | null } = {},
): Promise<Table> {
  // A page of reports asks for all of them at once.
  if (running >= 3) await new Promise<void>((go) => waiting.push(go));
  running++;
  try {
    const out = JSON.parse(
      await inOwnProcess(
        JSON.stringify({ path, sql, limit, from: dates.from ?? "0000-01-01", to: dates.to ?? "9999-12-31" }),
      ),
    ) as Table | { error: string };
    if ("error" in out) throw new Error(out.error);
    return out;
  } finally {
    running--;
    waiting.shift()?.();
  }
}

function inOwnProcess(input: string): Promise<string> {
  const script =
    typeof __dirname === "string"
      ? join(__dirname, "query.cjs")
      : fileURLToPath(new URL("./query.ts", import.meta.url));
  return new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [script], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      windowsHide: true,
    });
    let out = "",
      err = "";
    const finish = (f: () => void) => {
      clearTimeout(timer);
      f();
      p.kill("SIGKILL");
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error("the query took more than 5 seconds, so it was stopped"))),
      5000,
    );
    // The answer is one line, so there's no need to wait for the process to close.
    p.stdout.setEncoding("utf8").on("data", (s: string) => {
      out += s;
      if (s.endsWith("\n")) finish(() => resolve(out));
    });
    p.stderr.setEncoding("utf8").on("data", (s: string) => {
      err += s;
    });
    p.on("error", (e) => finish(() => reject(e)));
    p.on("close", () => finish(() => reject(new Error(`the query stopped unexpectedly. ${err.slice(0, 300)}`))));
    p.stdin.on("error", () => {
      /* it ended early, and close reports why */
    });
    p.stdin.end(input);
  });
}

// ---------- the reports page ----------

/** Built in reports. The app draws them from report_table and report_net_worth. */
const STANDARD = [
  {
    report: "income_and_spending",
    section: "Overview",
    name: "Income and spending",
    description: "What came in, what went out and what was left.",
  },
  { report: "in_and_out", section: "Overview", name: "In and out", description: "Money in beside money out." },
  { report: "net_worth", section: "Overview", name: "Net worth", description: "What you own minus what you owe." },
  {
    report: "spending_by_category",
    section: "Spending",
    name: "Spending by category",
    description: "Groups you can open up.",
  },
  {
    report: "spending_by_shop",
    section: "Spending",
    name: "Spending by shop",
    description: "Who you paid, largest first.",
  },
  { report: "income_by_source", section: "Income", name: "Income by source", description: "Who paid you." },
] as const;
const KEYS = STANDARD.map((s) => s.report);

const Show = z.enum(["out", "in"]).describe("out is spending, in is money that came in.");
const By = z.enum(["category", "group", "payee", "account"]);
const Every = z
  .enum(["week", "month", "year", "total"])
  .describe("What each column covers. total is one column for the whole period.");

/** What a line in a report is called, and which rows of v_transactions it covers. */
const NAMES = {
  category: "COALESCE(category, 'Uncategorized')",
  group: "COALESCE(category_group, 'Uncategorized')",
  payee: "payee",
  account: "account",
};

function columnsOf(from: string, to: string, every: In<typeof Every>) {
  const out: { from: string; to: string }[] = [];
  for (let start = from; start <= to; start = addDays(out.at(-1)!.to, 1)) {
    // Weeks run Monday to Sunday.
    const end =
      every === "total"
        ? to
        : every === "month"
          ? monthEnd(start)
          : every === "year"
            ? `${start.slice(0, 4)}-12-31`
            : addDays(start, 6 - ((new Date(start).getUTCDay() + 6) % 7));
    out.push({ from: start, to: end < to ? end : to });
  }
  return out;
}

/** A period and the same length of time before it. While it's still running, both stop at today's day. */
function pair(from: string, to: string) {
  const now = today(),
    wholeMonth = from.endsWith("-01") && to === monthEnd(to);
  if (!wholeMonth)
    return [
      { from, to },
      { from: addDays(from, -daysBetween(from, to) - 1), to: addDays(from, -1) },
    ];
  const months = wholeMonths(from, addDays(to, 1)),
    running = now >= from && now < to,
    before = addMonths(from, -months);
  return running
    ? [
        { from, to: now },
        { from: before, to: addMonths(now, -months) },
      ]
    : [
        { from, to },
        { from: before, to: addDays(from, -1) },
      ];
}

export const TableArgs = args({
  from: opt(date(), "Defaults to 12 months ago. Empty time before your first transaction is left off."),
  to: opt(date(), "Defaults to today."),
  show: opt(Show),
  by: opt(By, "What each row is. Defaults to category."),
  every: opt(Every, "Defaults to month."),
  compare: opt(z.boolean(), "Two columns instead: the whole period, then the same length of time before it."),
});
export function reportTable(db: Db, a: In<typeof TableArgs>) {
  const known = db.get("SELECT min(date) AS first, max(date) AS last FROM transactions")!,
    now = today(),
    by = a.by ?? "category";
  // Stops a far off date from making thousands of empty columns.
  const end = [monthEnd(now), known.last ?? now].sort()[1],
    to = a.to ? [a.to, end].sort()[0] : now;
  let from = a.from ?? onDay(addMonths(to, -11), 1);
  if (from > to) throw new Error("the start date is after the end date");
  const both = a.compare ? pair(from, a.to ?? to) : null;
  const start = known.first && !a.compare ? onDay(known.first, 1) : from;
  if (start > from && start <= to) from = start;
  const columns = both ?? columnsOf(from, to, a.every ?? "month");
  const zeros = () => columns.map(() => 0),
    money_in = zeros(),
    money_out = zeros();
  const rows = new Map<string, { name: string; group: string | null; values: number[] }>();
  const lines = db.all(
    `SELECT date, ${OUT} AS out, ${NAMES[by]} AS name, ${by === "category" ? NAMES.group : "NULL"} AS "group", sum(amount_cad) AS amount
     FROM v_transactions WHERE date BETWEEN ? AND ? AND (${IN} OR ${OUT}) GROUP BY 1, 2, 3, 4 ORDER BY 1`,
    both?.[1].from ?? from,
    to,
  );
  for (const x of lines) {
    const at = columns.findIndex((c) => x.date >= c.from && x.date <= c.to);
    if (at < 0) continue;
    if (x.out) money_out[at] -= x.amount;
    else money_in[at] += x.amount;
    if (!!x.out !== ((a.show ?? "out") === "out")) continue;
    const key = `${x.group}/${x.name}`;
    if (!rows.has(key)) rows.set(key, { name: x.name, group: x.group, values: zeros() });
    rows.get(key)!.values[at] += x.out ? -x.amount : x.amount;
  }
  const size = (r: { values: number[] }) => (both ? r.values[0] : r.values.reduce((n, v) => n + v, 0));
  return {
    from,
    to,
    first_transaction: known.first as string | null,
    columns,
    rows: [...rows.values()]
      .map((r) => ({ ...r, values: r.values.map(round2) }))
      .sort((x, y) => size(y) - size(x) || x.name.localeCompare(y.name)),
    money_in: money_in.map(round2),
    money_out: money_out.map(round2),
  };
}

export const LinesArgs = args({
  from: date(),
  to: date(),
  show: opt(Show, "Both if left out."),
  by: opt(By),
  name: opt(z.string(), "The row's name. Needs by."),
  group: opt(z.string()),
  limit: opt(z.number().int().min(1).max(5000), "Defaults to 500."),
});
/** What one number in report_table is made of. Works on splits, so it adds up exactly. */
export function reportLines(db: Db, a: In<typeof LinesArgs>) {
  if (a.name != null && !a.by) throw new Error("say what the name is with by");
  const where = `FROM v_transactions WHERE date BETWEEN $from AND $to AND ${a.show === "out" ? OUT : a.show === "in" ? IN : `(${IN} OR ${OUT})`}
    AND ($name IS NULL OR ${NAMES[a.by ?? "category"]} = $name) AND ($group IS NULL OR ${NAMES.group} = $group)`;
  const p = { from: a.from, to: a.to, name: a.name, group: a.group };
  const all = db.get(`SELECT count(*) AS total, sum(amount_cad) AS sum ${where}`, p)!;
  return {
    total: all.total as number,
    sum: round2(all.sum ?? 0),
    lines: db.all(
      `SELECT transaction_id, date, payee, account, category, amount_cad AS amount, memo ${where} ORDER BY date DESC, transaction_id DESC LIMIT ${a.limit ?? 500}`,
      p,
    ),
  };
}

const Spec = args({
  show: Show,
  by: By,
  every: Every,
  only: opt(z.string(), "Follow just this row, such as one category or shop."),
});

export const ReportSave = args({
  id: opt(id(), "Leave out to create a new report."),
  name: z.string(),
  description: opt(z.string()),
  spec: opt(Spec, "A report the app can draw and drill into without SQL. Prefer this when it's enough."),
  sql: opt(
    z.string(),
    "A SELECT statement, when a spec isn't enough. For charts, the first column is the label and the rest are numbers. Use date BETWEEN :from AND :to so it follows the period chosen in the app.",
  ),
  chart: opt(z.enum(["table", "bar", "line"]), "Defaults to bar."),
  on_dashboard: opt(z.boolean(), "Put it on the dashboard as well."),
});
/** Runs the SQL once before anything is saved. */
export async function reportCheck(db: Db, a: In<typeof ReportSave>) {
  if (!a.sql === !a.spec) throw new Error("a report needs either sql or a spec");
  if (a.sql && (await runSql(db.path, a.sql, 1)).columns.length < 2 && a.chart !== "table")
    throw new Error("a chart needs a label column and at least one number column");
}
export function reportSave(db: Db, a: In<typeof ReportSave>) {
  if (a.id) exists(db, "saved_reports", a.id);
  const name = a.name.trim();
  if (!name) throw new Error("the report needs a name");
  const inserted = db.insert(
    `INSERT INTO saved_reports(id, name, description, sql, chart, spec) VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description, sql = excluded.sql, chart = excluded.chart, spec = excluded.spec`,
    a.id,
    name,
    a.description,
    a.sql || null,
    a.chart ?? "bar",
    a.spec && JSON.stringify(a.spec),
  );
  const report = a.id ?? inserted;
  if (a.on_dashboard) place(db, [...onDashboard(db).filter((r) => r !== report), report]);
  return { summary: `Saved report ${name}`, id: report };
}

const onDashboard = (db: Db): (string | number)[] =>
  db.all("SELECT COALESCE(standard, report_id) AS report FROM dashboard ORDER BY position").map((r) => r.report);

export const reportList = (db: Db) => ({
  dashboard: onDashboard(db),
  standard: STANDARD,
  reports: db
    .all("SELECT id, name, description, sql, chart, spec FROM saved_reports ORDER BY name COLLATE NOCASE")
    .map((r) => ({
      ...r,
      spec: r.spec && JSON.parse(r.spec),
      follows_period: !!r.spec || /[:@$](from|to)\b/.test(r.sql),
    })),
});

export const RunArgs = args({
  id: id(),
  from: opt(date(), "For reports that follow the period. Everything if left out."),
  to: opt(date()),
});
export function reportRun(db: Db, a: In<typeof RunArgs>): Table | Promise<Table> {
  const r = db.get("SELECT sql, spec FROM saved_reports WHERE id = ?", a.id);
  if (!r) throw new Error(`there is no report with id ${a.id}`);
  if (!r.spec) return query(db, { sql: r.sql, from: a.from, to: a.to });
  const spec: In<typeof Spec> = JSON.parse(r.spec),
    t = reportTable(db, { ...spec, only: undefined, from: a.from ?? "0000-01-01", to: a.to } as In<typeof TableArgs>);
  const all = spec.show === "out" ? t.money_out : t.money_in;
  const values = spec.only
    ? t.columns.map((_, i) => round2(t.rows.reduce((n, x) => n + (x.name === spec.only ? x.values[i] : 0), 0)))
    : all;
  return {
    columns: ["from", spec.only ?? (spec.show === "out" ? "spent" : "came in")],
    rows: t.columns.map((c, i) => [c.from, values[i]]),
    truncated: false,
  };
}
export function reportDelete(db: Db, a: In<typeof Id>) {
  const name = nameOf(db, "saved_reports", a.id);
  db.run("DELETE FROM dashboard WHERE report_id = ?", a.id);
  db.run("DELETE FROM saved_reports WHERE id = ?", a.id);
  return { summary: `Deleted report ${name}` };
}

function place(db: Db, reports: (string | number)[]) {
  for (const gone of onDashboard(db).filter((r) => !reports.includes(r)))
    db.run("DELETE FROM dashboard WHERE standard IS ? OR report_id = ?", gone, gone);
  const have = onDashboard(db);
  reports.forEach((r, i) => {
    const column = typeof r === "string" ? "standard" : "report_id";
    db.run(
      have.includes(r)
        ? `UPDATE dashboard SET position = $at WHERE ${column} = $r`
        : `INSERT INTO dashboard(${column}, position) VALUES($r, $at)`,
      { r, at: i + 1 },
    );
  });
}

export const DashboardSet = args({
  reports: z
    .array(z.union([z.enum(KEYS), id()]))
    .describe(
      "Everything that should be on the dashboard, first to last: keys of standard reports and ids of saved ones.",
    ),
});
export function dashboardSet(db: Db, a: In<typeof DashboardSet>) {
  const next = [...new Set(a.reports)],
    had = onDashboard(db);
  const called = (r: string | number) =>
    typeof r === "number" ? nameOf(db, "saved_reports", r) : STANDARD.find((s) => s.report === r)!.name;
  const added = next.filter((r) => !had.includes(r)).map(called),
    gone = had.filter((r) => !next.includes(r as never)).map(called);
  place(db, next);
  const words = [
    added.length && `Put ${added.join(", ")} on the dashboard`,
    gone.length && `Took ${gone.join(", ")} off the dashboard`,
  ].filter(Boolean);
  return { summary: words.join(". ") || "Rearranged the dashboard" };
}

/** What a new dashboard shows: a summary, a chart and a list. */
export const startDashboard = (db: Db) => place(db, ["income_and_spending", "in_and_out", "spending_by_shop"]);
