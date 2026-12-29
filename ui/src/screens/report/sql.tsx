// Reports written in SQL.
import { useState } from "react";
import { day, run, sentence, useRead, write } from "../../api";
import { Chart } from "../../chart";
import { Field, FormDialog } from "../../parts";
import { PeriodSelect, type Span } from "../../periods";
import type { Desk, Look, Saved } from "./model";
import { DeleteReport } from "./sentence";
import { Head } from "./shared";

type Value = string | number | null;
interface Result {
  columns: string[];
  rows: Value[][];
  truncated: boolean;
}

const EXAMPLE = `SELECT month, -sum(amount_cad) AS spent
FROM v_transactions
WHERE category = 'Groceries' AND date BETWEEN :from AND :to
GROUP BY month
ORDER BY month`;
const HINT =
  "It can only read. The first column is the label and the rest are numbers. " +
  ":from and :to are the dates of the chosen period. Your agent can write these for you.";

export const useRun = (r: Saved, { from, to }: Span) =>
  useRead<Result>("report_run", { id: r.id, ...(r.follows_period && { from, to }) }, r.sql !== null);

// ---------- showing a result ----------

const number = (n: number) => n.toLocaleString("en-CA", { maximumFractionDigits: 2 }).replace("-", "\u2212");
const isDate = (v: Value): v is string => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v);
export function show(v: Value) {
  if (typeof v === "number") return number(v);
  return isDate(v) ? day(v) : (v ?? "");
}

/** Which columns hold numbers. The first is always the label. */
export const numeric = (r: Result) =>
  r.columns.map((_, i) => i).filter((i) => i > 0 && r.rows.some((row) => typeof row[i] === "number"));

/** Shortens "Jan 2026" to fit under a bar. */
const label = (v: Value) => String(show(v)).replace(/^([A-Z][a-z]{2}) (\d\d)(\d\d)$/, "$1 \u2019$3");

/** Two colours stay easy to tell apart, so wider results are only a table. */
export const canChart = (result: Result, chart: Look) => chart !== "table" && [1, 2].includes(numeric(result).length);

export function ResultChart({ result, chart, height }: { result: Result; chart: Look; height?: number }) {
  if (chart === "table" || !canChart(result, chart)) return null;
  const series = numeric(result).map((column, k) => ({
    name: result.columns[column],
    color: k ? "var(--s2)" : "var(--s1)",
    values: result.rows.map((row) => {
      const v = row[column];
      return typeof v === "number" ? v : null;
    }),
  }));
  return (
    <Chart
      kind={chart}
      bare
      height={height}
      format={number}
      labels={result.rows.map((r) => label(r[0]))}
      series={series}
    />
  );
}

function ResultTable({ result }: { result: Result }) {
  if (!result.rows.length) return <p className="dim">Nothing matched.</p>;
  const numbers = numeric(result);
  const look = (v: Value, column: number) => {
    if (numbers.includes(column)) return "num";
    return isDate(v) ? "tight" : undefined;
  };
  return (
    <div className="result">
      <table>
        <thead>
          <tr>
            {result.columns.map((c, i) => (
              <th key={i} className={numbers.includes(i) ? "num" : undefined}>
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {result.rows.map((row, i) => (
            <tr key={i}>
              {row.map((v, k) => (
                <td key={k} className={look(v, k)}>
                  {show(v)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {result.truncated && <p className="hint">Only the first {result.rows.length} rows are shown.</p>}
    </div>
  );
}

// ---------- the report ----------

export function SqlReport({ saved, desk }: { saved: Saved; desk: Desk }) {
  const [edit, setEdit] = useState(false);
  const { data, error } = useRun(saved, desk.period);
  return (
    <>
      <Head k={saved.id} name={saved.name} desk={desk} csv={() => (data ? [data.columns, ...data.rows] : [])}>
        <button className="btn" onClick={() => setEdit(true)}>
          Edit
        </button>
      </Head>
      <div className="tools">
        {saved.follows_period ? (
          <label>
            Period <PeriodSelect period={desk.period} setPeriod={desk.setPeriod} />
          </label>
        ) : (
          <span className="hint">This report sets its own dates.</span>
        )}
      </div>
      <div className="body">
        {saved.description && <p className="hint about">{saved.description}</p>}
        {error && <p className="note bad">{sentence(String(error))}</p>}
        {!error && data && (
          <>
            <ResultChart result={data} chart={saved.chart} />
            <ResultTable result={data} />
          </>
        )}
      </div>
      {edit && <SqlDialog saved={saved} desk={desk} onClose={() => setEdit(false)} />}
    </>
  );
}

export function SqlDialog({ saved, desk, onClose }: { saved?: Saved; desk: Desk; onClose: () => void }) {
  const [name, setName] = useState(saved?.name ?? "");
  const [about, setAbout] = useState(saved?.description ?? "");
  const [sql, setSql] = useState(saved?.sql ?? EXAMPLE);
  const [chart, setChart] = useState<Look>(saved?.chart ?? "bar");
  const [result, setResult] = useState<Result>();
  const [error, setError] = useState("");

  const test = async () => {
    const { from, to } = desk.period;
    try {
      setResult(await run<Result>("query", { sql, limit: 200, from, to }));
      setError("");
    } catch (e) {
      setResult(undefined);
      setError(sentence(String(e)));
    }
  };
  const save = async () => {
    const r = await write("report_save", {
      id: saved?.id,
      name,
      sql,
      chart,
      description: about || undefined,
      on_dashboard: !saved,
    });
    if (r) desk.go(r.id);
    return r;
  };
  const removed = () => {
    onClose();
    desk.go("dashboard");
  };

  return (
    <FormDialog
      title={saved ? "Edit report" : "New SQL report"}
      action="Save report"
      onClose={onClose}
      onSave={save}
      extra={
        <>
          {saved && <DeleteReport id={saved.id} onDone={removed} />}
          <button type="button" className="btn" onClick={() => void test()}>
            Try it
          </button>
        </>
      }
    >
      <div className="form">
        <Field label="Name">
          <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Show as">
          <select value={chart} onChange={(e) => setChart(e.target.value as Look)}>
            <option value="bar">Bars</option>
            <option value="line">Line</option>
            <option value="table">Table</option>
          </select>
        </Field>
        <Field wide label="Description">
          <input value={about} onChange={(e) => setAbout(e.target.value)} placeholder="Optional" />
        </Field>
      </div>
      <Field label="SQL" hint={HINT}>
        <textarea className="mono" rows={7} spellCheck={false} value={sql} onChange={(e) => setSql(e.target.value)} />
      </Field>
      {error && <p className="note bad">{error}</p>}
      {result && (
        <>
          <ResultChart result={result} chart={chart} height={160} />
          <ResultTable result={result} />
        </>
      )}
    </FormDialog>
  );
}
