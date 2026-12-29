import { z } from "zod";
import type { Db } from "./db.ts";

/** Money is whole cents in storage and dollars at the command boundary. */
export function cents(dollars: number): number {
  if (!Number.isFinite(dollars) || Math.abs(dollars) > 1e12) throw new Error(`${dollars} is not a usable amount`);
  return Math.sign(dollars) * Math.round(Math.abs(dollars) * 100) || 0;
}
export const maybeCents = (n: number | null | undefined) => (n == null ? null : cents(n));
export const dollars = (cents: number) => cents / 100;
export const maybeDollars = (n: number | null) => (n === null ? null : dollars(n));
export const round2 = (n: number) => Math.round(n * 100) / 100 || 0;
export const show = (cents: number) =>
  `$${dollars(Math.abs(cents)).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
export const tidy = (s: string) => s.trim().split(/\s+/).join(" ");

// ---------- dates ----------
// Dates are text like 2026-01-31, which sorts correctly. Maths goes through UTC so clock changes can't shift a day.

const DAY = 86_400_000;
export const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const ymd = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
export const parts = (d: string) => d.split("-").map(Number) as [number, number, number];
export const realDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && ymd(...parts(d)) === d;
export const today = () => {
  const n = new Date();
  return ymd(n.getFullYear(), n.getMonth() + 1, n.getDate());
};
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
export const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * DAY).toISOString().slice(0, 10);
export const dayOf = (d: string) => Number(d.slice(8));
export const monthEnd = (d: string) => {
  const [y, m] = parts(d);
  return ymd(y, m + 1, 0);
};
/** The given day of that month, or the month's last day if it's shorter. */
export const onDay = (d: string, day: number) => {
  const [y, m] = parts(d);
  return ymd(y, m, Math.min(Math.max(day, 1), dayOf(monthEnd(d))));
};
export const addMonths = (d: string, n: number) => {
  const [y, m, day] = parts(d);
  return onDay(ymd(y, m + n, 1), day);
};
export const wholeMonths = (a: string, b: string) => {
  const [y1, m1, d1] = parts(a),
    [y2, m2, d2] = parts(b);
  return (y2 - y1) * 12 + m2 - m1 - Number(d2 < d1);
};

/** The next occurrence after d. The anchor keeps "the 31st" from drifting to the 28th. */
export function advance(d: string, cadence: string, anchor: number): string {
  const later = (n: number) => onDay(addMonths(onDay(d, 1), n), anchor);
  if (cadence === "weekly") return addDays(d, 7);
  if (cadence === "biweekly") return addDays(d, 14);
  if (cadence === "semimonthly") {
    // The anchor day and 15 days later: the 1st and 16th, or the 15th and month end.
    const [a, b] = anchor <= 15 ? [anchor, anchor + 15] : [anchor - 15, anchor];
    if (d < onDay(d, a)) return onDay(d, a);
    if (d < onDay(d, b)) return onDay(d, b);
    return onDay(addMonths(onDay(d, 1), 1), a);
  }
  return later(cadence === "monthly" ? 1 : cadence === "quarterly" ? 3 : 12);
}

// ---------- arguments ----------

export const id = () => z.number().int();
export const date = () => z.string().refine(realDate, "should be a date like 2026-01-31");
/** Agents often send null for something they mean to leave out. */
export const opt = <T extends z.ZodType>(t: T, about?: string) => (about ? t.nullish().describe(about) : t.nullish());
export const args = <T extends z.ZodRawShape>(shape: T) => z.strictObject(shape);
export const Empty = args({});
export const Id = args({ id: id() });
export const Ids = args({ transaction_ids: z.array(id()) });
export type In<T extends z.ZodType> = z.output<T>;

export function exists(db: Db, table: string, id: number) {
  if (db.value(`SELECT 1 FROM ${table} WHERE id = ?`, id) === undefined) {
    throw new Error(
      `there is no ${table === "categories" ? "category" : table.replace(/s$/, "").replace("_", " ")} with id ${id}`,
    );
  }
}
export const nameOf = (db: Db, table: string, id: number): string => {
  exists(db, table, id);
  return db.value(`SELECT name FROM ${table} WHERE id = ?`, id);
};
export const filled = (s: string | null | undefined) => s?.trim() || null;
