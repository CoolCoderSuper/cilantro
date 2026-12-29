// The built in reports: rows down the side, periods across the top.
import { useEffect, useRef, useState } from "react";
import { day } from "../../api";
import { Chart, type Series } from "../../chart";
import { PeriodSelect, type Span } from "../../periods";
import {
  type Cell,
  type Desk,
  type Every,
  type Line,
  type Show,
  type Table,
  between,
  groupsOf,
  headings,
  minus,
  naming,
  plain,
  sum,
  useTable,
} from "./model";
import { Head } from "./shared";

// ---------- rows ----------

interface Row {
  name: string;
  look?: "part" | "kid" | "total" | "end";
  /** Left out for a heading, which has no numbers. */
  values?: number[];
  /** Which transactions its numbers come from. */
  find?: Partial<Cell>;
  group?: string;
  /** Whether it's a group that folds. */
  kids?: boolean;
}

const moneyIn = (t: Table, name: string, look?: Row["look"]): Row => ({
  name,
  look,
  values: t.money_in,
  find: { show: "in" },
});
const moneyOut = (t: Table, name: string, look?: Row["look"]): Row => ({
  name,
  look,
  values: t.money_out,
  find: { show: "out" },
});
const leftOver = (t: Table): Row => ({
  name: "Left over",
  look: "end",
  values: minus(t.money_in, t.money_out),
  find: {},
});

const payeeRows = (lines: Line[], show: Show, look?: Row["look"]) =>
  lines.map((r): Row => ({ name: r.name, look, values: r.values, find: { show, by: "payee", name: r.name } }));

/** Each group, with its categories under it unless it's folded shut. */
function groupRows(lines: Line[], shut: Set<string>) {
  return groupsOf(lines).flatMap((g): Row[] => {
    // A category outside any group is a group of its own, with nothing to unfold.
    const kids = g.kids.length > 1 || g.kids[0].name !== g.name;
    const group: Row = {
      name: g.name,
      values: g.values,
      group: g.name,
      kids,
      find: { show: "out", by: "group", name: g.name },
    };
    if (!kids || shut.has(g.name)) return [group];
    return [
      group,
      ...g.kids.map((c): Row => ({
        name: c.name,
        look: "kid",
        values: c.values,
        find: { show: "out", by: "category", name: c.name, group: g.name },
      })),
    ];
  });
}

/** `came` is where the money came from, for the one report that shows both. */
function rowsFor(k: string, t: Table, came: Table | undefined, shut: Set<string>): Row[] {
  switch (k) {
    case "income_and_spending":
      return [
        { name: "Money in" },
        ...payeeRows(came?.rows ?? [], "in", "part"),
        moneyIn(t, "Total in", "total"),
        { name: "Money out" },
        ...groupRows(t.rows, shut),
        moneyOut(t, "Total out", "total"),
        leftOver(t),
      ];
    case "in_and_out":
      return [moneyIn(t, "Money in"), moneyOut(t, "Money out"), leftOver(t)];
    case "income_by_source":
      return [...payeeRows(t.rows, "in"), moneyIn(t, "Total in", "end")];
    case "spending_by_category":
      return [...groupRows(t.rows, shut), moneyOut(t, "Total spent", "end")];
    default:
      return [...payeeRows(t.rows, "out"), moneyOut(t, "Total spent", "end")];
  }
}

function seriesFor(k: string, t: Table): Series[] {
  const both = k === "income_and_spending" || k === "in_and_out";
  if (both)
    return [
      { name: "Money in", color: "var(--s1)", values: t.money_in },
      { name: "Money out", color: "var(--s2)", values: t.money_out },
    ];
  return k === "income_by_source"
    ? [{ name: "Came in", color: "var(--s1)", values: t.money_in }]
    : [{ name: "Spent", color: "var(--s1)", values: t.money_out }];
}

// ---------- columns ----------

/** `spans` is the dates each number in a row covers, and `in` how to say them. */
interface Columns {
  names: string[];
  heads: string[];
  spans: (Span & { in: string })[];
  totals: boolean;
}

function columnsFor(t: Table, every: Every, compare: boolean): Columns {
  if (compare) {
    const names = t.columns.map(between);
    return {
      names,
      heads: [...names, "Change", "%"],
      spans: t.columns.map((c, i) => ({ ...c, in: names[i] })),
      totals: false,
    };
  }
  const names = headings(t.columns, every);
  const spans = t.columns.map((c, i) => ({ ...c, in: naming(c, names[i], every) }));
  if (t.columns.length < 2) return { names, heads: names, spans, totals: false };
  const whole = { from: t.from, to: t.to, in: "the whole period" };
  return { names, heads: [...names, "Total"], spans: [...spans, whole], totals: true };
}

const across = (values: number[], { totals }: Columns) => (totals ? [...values, sum(values)] : values);

/** How much more than the period before, in dollars and as a percent. */
function change([now, before]: number[]): [number, string] {
  const by = sum([now, -before]);
  if (Math.abs(before) < 0.005) return [by, ""];
  return [by, `${Math.round(((now - before) / Math.abs(before)) * 100)}%`.replace("-", "\u2212")];
}

// ---------- the report ----------

export function StandardReport({ k, name, desk }: { k: string; name: string; desk: Desk }) {
  const { period, cell, setCell } = desk;
  const [every, setEvery] = useState<Every>("month");
  const [compare, setCompare] = useState(false);
  const [chart, setChart] = useState(true);
  const [shut, setShut] = useState<Set<string>>(new Set());

  const income = k === "income_by_source";
  const args = { from: period.from, to: period.to, ...(compare ? { compare } : { every }) };
  const by = k === "spending_by_shop" ? "payee" : "category";
  const out = useTable({ ...args, show: "out", by }, !income);
  const came = useTable({ ...args, show: "in", by: "payee" }, income || k === "income_and_spending");
  const t = income ? came : out;

  // Keeps the chosen number in view when the list of transactions opens under it.
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (cell && t) body.current?.querySelector(".cell[aria-pressed=true]")?.scrollIntoView({ block: "nearest" });
  }, [cell, !t, came?.rows.length]);

  if (!t) return <Head k={k} name={name} desk={desk} csv={() => []} />;

  const rows = rowsFor(k, t, came, shut);
  const columns = columnsFor(t, every, compare);
  const csv = () => [
    ["", ...columns.heads],
    ...rows.map(({ name, values }) => {
      if (!values) return [name];
      return [name, ...across(values, columns), ...(compare ? change(values) : [])];
    }),
  ];
  const fold = (group: string) => {
    const next = new Set(shut);
    if (!next.delete(group)) next.add(group);
    setShut(next);
  };
  // Oldest first, like every other chart.
  const order = <T,>(list: T[]) => (compare ? [...list].reverse() : list);

  return (
    <>
      <Head k={k} name={name} desk={desk} csv={csv}>
        <button className="btn quiet" onClick={() => setChart(!chart)}>
          {chart ? "Hide chart" : "Show chart"}
        </button>
      </Head>
      <div className="tools">
        <label>
          Period <PeriodSelect period={period} setPeriod={desk.setPeriod} />
        </label>
        <label>
          Columns{" "}
          <EverySelect
            every={compare ? "total" : every}
            disabled={compare}
            onChange={(e) => {
              setEvery(e);
              setCell(null);
            }}
          />
        </label>
        <label>
          Compare{" "}
          <CompareSelect
            on={compare}
            onChange={(on) => {
              setCompare(on);
              setCell(null);
            }}
          />
        </label>
      </div>
      <div className="body" ref={body}>
        {compare && <CompareNote table={t} />}
        {chart && (
          <Chart
            kind="bar"
            bare
            height={180}
            labels={order(columns.names)}
            series={seriesFor(k, t).map((s) => ({ ...s, values: order(s.values) }))}
          />
        )}
        <table className="sheet">
          <thead>
            <tr>
              <th />
              {columns.heads.map((h, i) => (
                <th key={i}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <SheetRow
                key={i}
                row={row}
                columns={columns}
                compare={compare}
                desk={desk}
                open={!shut.has(row.group!)}
                onFold={() => fold(row.group!)}
              />
            ))}
          </tbody>
        </table>
        {!t.rows.length && !came?.rows.length && (
          <p className="dim" style={{ paddingTop: 12 }}>
            Nothing in this period.
          </p>
        )}
      </div>
    </>
  );
}

const EverySelect = ({
  every,
  disabled,
  onChange,
}: {
  every: Every;
  disabled: boolean;
  onChange: (e: Every) => void;
}) => (
  <select value={every} disabled={disabled} onChange={(e) => onChange(e.target.value as Every)}>
    <option value="week">Weeks</option>
    <option value="month">Months</option>
    <option value="year">Years</option>
    <option value="total">Total only</option>
  </select>
);

const CompareSelect = ({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) => (
  <select value={on ? "1" : ""} onChange={(e) => onChange(!!e.target.value)}>
    <option value="">Nothing</option>
    <option value="1">Period before</option>
  </select>
);

/** Warns when the period before starts earlier than the first transaction. */
function CompareNote({ table: { first_transaction: first, columns } }: { table: Table }) {
  const before = columns[1];
  if (first === null || !before) return null;
  if (before.to < first)
    return <p className="note">There's nothing to compare with. Your first transaction is from {day(first)}.</p>;
  if (before.from < first)
    return <p className="note">Your first transaction is from {day(first)}, so the period before is incomplete.</p>;
  return null;
}

interface SheetRowProps {
  row: Row;
  columns: Columns;
  compare: boolean;
  desk: Desk;
  open: boolean;
  onFold: () => void;
}
function SheetRow({ row, columns, compare, desk: { cell, setCell }, open, onFold }: SheetRowProps) {
  const { name, values, find } = row;
  if (!values)
    return (
      <tr className="part-of">
        <th scope="rowgroup" colSpan={columns.heads.length + 1}>
          {name}
        </th>
      </tr>
    );
  const isChosen = (span: Span) =>
    !!cell &&
    cell.from === span.from &&
    cell.to === span.to &&
    (["show", "by", "name", "group"] as const).every((x) => cell[x] === find![x]);
  return (
    <tr className={row.look}>
      <td className="cut" title={name}>
        <RowName row={row} open={open} onFold={onFold} />
      </td>
      {across(values, columns).map((value, i) => {
        if (value === 0)
          return (
            <td key={i}>
              <span className="none">0.00</span>
            </td>
          );
        // Money in and money out load separately, so right after a change one can still have the old columns.
        if (!columns.spans[i]) return null;
        const { in: when, ...span } = columns.spans[i];
        const chosen = isChosen(span);
        const choose = () =>
          setCell(chosen ? null : { ...find, from: span.from, to: span.to, label: `${name}, ${when}` });
        return (
          <td key={i}>
            <button type="button" className="cell" aria-pressed={chosen} onClick={choose}>
              {plain(value)}
            </button>
          </td>
        );
      })}
      {compare && <ChangeCells values={values} />}
    </tr>
  );
}

function RowName({ row, open, onFold }: { row: Row; open: boolean; onFold: () => void }) {
  if (!row.kids) return row.group ? <span className="flat">{row.name}</span> : row.name;
  return (
    <button type="button" className="fold" aria-expanded={open} onClick={onFold}>
      <svg viewBox="0 0 10 10" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.8">
        <path d="M3 1l4 4-4 4" />
      </svg>
      {row.name}
    </button>
  );
}

function ChangeCells({ values }: { values: number[] }) {
  const [by, percent] = change(values),
    plus = by > 0 && "+";
  return (
    <>
      <td>
        {plus}
        {plain(by)}
      </td>
      <td>
        {percent && plus}
        {percent}
      </td>
    </>
  );
}
