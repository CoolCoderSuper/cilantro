// What reports are made of, and the arithmetic they share.
import { day, month, useRead } from "../../api";
import type { Period, Span } from "../../periods";

/** A built in report's key, or the id of a saved one. */
export type Key = string | number;
export type Show = "out" | "in";
export type By = "category" | "group" | "payee" | "account";
export type Every = "week" | "month" | "year" | "total";
export interface Spec {
  show: Show;
  by: By;
  every: Every;
  only?: string | null;
}
export type Look = "table" | "bar" | "line";
export interface Saved {
  id: number;
  name: string;
  description: string | null;
  sql: string | null;
  spec: Spec | null;
  chart: Look;
  follows_period: boolean;
}

export interface Line {
  name: string;
  group: string | null;
  values: number[];
}
export interface Table extends Span {
  first_transaction: string | null;
  columns: Span[];
  rows: Line[];
  money_in: number[];
  money_out: number[];
}
interface Worth {
  net: number;
  points: { date: string; assets: number; debts: number; net: number }[];
  left_out_no_rate: string[];
}

/** What one number covers. */
export interface Cell extends Span {
  show?: Show;
  by?: By;
  name?: string;
  group?: string;
  label: string;
}
/** What every open report shares. */
export interface Desk {
  period: Period;
  setPeriod: (p: Period) => void;
  pins: Key[];
  pin: (k: Key) => void;
  go: (k: Key) => void;
  cell: Cell | null;
  setCell: (c: Cell | null) => void;
}

export const useTable = (args: Partial<Spec> & Span & { compare?: boolean }, enabled = true) =>
  useRead<Table>("report_table", args, enabled).data;
export const useWorth = (args: Partial<Span> & { months?: number }) => useRead<Worth>("report_net_worth", args).data;

// ---------- numbers ----------

const MINUS = "\u2212";
export const plain = (n: number) =>
  n.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).replace("-", MINUS);
export const sum = (list: number[]) => Math.round(list.reduce((n, v) => n + v, 0) * 100) / 100;
export const minus = (a: number[], b: number[]) => a.map((v, i) => sum([v, -b[i]]));

/** Categories added up into their groups. */
export function groupsOf(rows: Line[]) {
  const groups = Map.groupBy(rows, (r) => r.group ?? r.name);
  return [...groups].map(([name, kids]) => {
    const values = kids[0].values.map((_, i) => sum(kids.map((k) => k.values[i])));
    return { name, kids, values };
  });
}

/** One name's numbers in each column. The same name can be in two groups. */
export const valuesFor = (t: Table, name: string) =>
  t.columns.map((_, i) => sum(t.rows.filter((r) => r.name === name).map((r) => r.values[i])));

// ---------- names for periods ----------

const monthOnly = (date: string) =>
  new Date(`${date}T00:00`).toLocaleDateString("en-CA", { month: "short" }).replace(".", "");

/** Short names for a table's columns. Years only appear when there's more than one. */
export function headings(columns: Span[], every: Every): string[] {
  const year = (c: Span) => c.from.slice(0, 4);
  const manyYears = columns.length > 0 && year(columns[0]) !== year(columns.at(-1)!);
  return columns.map((c) => {
    if (every === "total") return "Total";
    if (every === "year") return year(c);
    if (every === "week") return day(c.from);
    return manyYears ? month(c.from) : monthOnly(c.from);
  });
}

export const between = (c: Span) => (c.from === c.to ? day(c.from) : `${day(c.from)} to ${day(c.to)}`);

/** A column's name inside a sentence. */
export function naming(column: Span, heading: string, every: Every) {
  if (every === "week") return between(column);
  return every === "total" ? "the whole period" : heading;
}
