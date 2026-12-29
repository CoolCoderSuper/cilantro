// Pieces every open report uses: its heading, its star, and the transactions behind a number.
import { type ReactNode, useState } from "react";
import { type Tx, day, money, notify, plural, run, sentence, useRead } from "../../api";
import { TransactionDialog } from "../../dialogs";
import { type Cell, type Desk, type Key, plain } from "./model";

const STAR = "M10 2.2l2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4L2.2 7.9l5.4-.8z";
export const Star = ({ on }: { on: boolean }) => (
  <svg
    viewBox="0 0 20 20"
    aria-hidden
    fill={on ? "currentColor" : "none"}
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinejoin="round"
  >
    <path d={STAR} />
  </svg>
);

/** Puts a report on the dashboard, or takes it off. */
export function Pin({ k, name, desk }: { k: Key; name: string; desk: Desk }) {
  const on = desk.pins.includes(k);
  return (
    <button
      type="button"
      className="star"
      aria-pressed={on}
      aria-label={`${name} on the dashboard`}
      title={on ? "Take off the dashboard" : "Put on the dashboard"}
      onClick={() => desk.pin(k)}
    >
      <Star on={on} />
    </button>
  );
}

// ---------- heading and export ----------

type Value = string | number | null;

function quoted(value: Value) {
  let s = String(value ?? "");
  // A spreadsheet would run text that starts like a formula.
  if (typeof value === "string" && /^[=+@\t-]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

async function exportCsv(name: string, rows: Value[][]) {
  const file = `${name.replace(/[\\/:*?"<>|]/g, "-")}.csv`;
  const text = rows.map((row) => row.map(quoted).join(",")).join("\r\n");
  const r = await window.cilantro.saveFile(file, text);
  if ("error" in r) notify(sentence(r.error), { bad: true });
  else if (r.ok) notify(`Saved ${r.ok}`);
}

interface HeadProps {
  /** Leave out for a report that isn't saved, which can't go on the dashboard. */
  k?: Key;
  name: string;
  desk: Desk;
  csv: () => Value[][];
  children?: ReactNode;
}
export const Head = ({ k, name, desk, csv, children }: HeadProps) => (
  <header className="head">
    <h1 className="cut">{name}</h1>
    {k !== undefined && <Pin k={k} name={name} desk={desk} />}
    <span className="grow" />
    {children}
    <button className="btn" onClick={() => void exportCsv(name, csv())}>
      Export
    </button>
  </header>
);

// ---------- the transactions behind a number ----------

interface Found {
  total: number;
  sum: number;
  lines: { transaction_id: number; date: string; payee: string; memo: string | null; amount: number }[];
}

/** Clicking a transaction opens it, so a wrong category can be fixed on the spot. */
export function Lines({ cell, children }: { cell: Cell; children?: (total: number, amount: number) => ReactNode }) {
  const { label: _, ...args } = cell;
  const { data } = useRead<Found>("report_lines", args);
  const [edit, setEdit] = useState<Tx | null>(null);
  const open = async (id: number) => {
    const { transactions } = await run<{ transactions: Tx[] }>("transaction_search", { ids: [id] });
    setEdit(transactions[0] ?? null);
  };
  const amount = data ? (cell.show === "out" ? 0 - data.sum : data.sum) : 0;
  return (
    <>
      {children?.(data?.total ?? 0, amount)}
      <div className="found">
        {data?.lines.map((t, i) => (
          <button key={i} type="button" className="mini" onClick={() => void open(t.transaction_id)}>
            <span className="dim when">{day(t.date)}</span>
            <span className="cut">
              {t.payee}
              {t.memo && <span className="dim"> {t.memo}</span>}
            </span>
            <span>{plain(t.amount)}</span>
          </button>
        ))}
        {data && data.total > data.lines.length && (
          <p className="hint">Only the newest {data.lines.length} are shown.</p>
        )}
      </div>
      {edit && <TransactionDialog tx={edit} onClose={() => setEdit(null)} />}
    </>
  );
}

export const LinesPane = ({ cell, onClose }: { cell: Cell; onClose: () => void }) => (
  <section className="under" aria-label="Transactions">
    <Lines cell={cell}>
      {(total, amount) => (
        <header>
          <div className="grow">
            <h2 className="cut">{cell.label}</h2>
            <span className="hint">
              {plural(total, "transaction")}, {money(amount)}
            </span>
          </div>
          <button type="button" className="btn quiet" onClick={onClose}>
            Close
          </button>
        </header>
      )}
    </Lines>
  </section>
);
