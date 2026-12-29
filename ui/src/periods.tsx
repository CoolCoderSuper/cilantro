// The stretch of time a report or a filter covers.
import { iso } from "./api";

export interface Span {
  from: string;
  to: string;
}
export interface Period extends Span {
  pick: string;
}

const PERIODS: [string, string, (y: number, m: number) => [Date, Date]][] = [
  ["this-month", "This month", (y, m) => [new Date(y, m, 1), new Date(y, m + 1, 0)]],
  ["last-month", "Last month", (y, m) => [new Date(y, m - 1, 1), new Date(y, m, 0)]],
  ["3-months", "Last 3 months", (y, m) => [new Date(y, m - 2, 1), new Date(y, m + 1, 0)]],
  ["12-months", "Last 12 months", (y, m) => [new Date(y, m - 11, 1), new Date(y, m + 1, 0)]],
  ["this-year", "This year", (y) => [new Date(y, 0, 1), new Date(y, 11, 31)]],
  ["last-year", "Last year", (y) => [new Date(y - 1, 0, 1), new Date(y - 1, 11, 31)]],
  ["all", "All time", (y, m) => [new Date(1970, 0, 1), new Date(y, m + 1, 0)]],
];
export function periodOf(pick: string): Period {
  const now = new Date(),
    [from, to] = PERIODS.find(([k]) => k === pick)![2](now.getFullYear(), now.getMonth());
  return { pick, from: iso(from), to: iso(to) };
}
export function PeriodSelect({
  period,
  setPeriod,
  words = (l) => l,
}: {
  period: Period;
  setPeriod: (p: Period) => void;
  words?: (label: string) => string;
}) {
  const set = (key: "from" | "to") => (value: string) => {
    if (!value) return;
    const next = { ...period, [key]: value };
    setPeriod(next.from > next.to ? { ...next, from: value, to: value } : next);
  };
  return (
    <>
      <select
        aria-label="Period"
        value={period.pick}
        onChange={(e) => {
          const pick = e.target.value;
          // Choosing dates starts from what's showing. All time has no useful first date.
          setPeriod(
            pick !== "custom" ? periodOf(pick) : { ...(period.pick === "all" ? periodOf("12-months") : period), pick },
          );
        }}
      >
        {PERIODS.map(([k, l]) => (
          <option key={k} value={k}>
            {words(l)}
          </option>
        ))}
        <option value="custom">{words("Dates you pick")}</option>
      </select>
      {period.pick === "custom" && (
        <span className="row">
          <input type="date" aria-label="From" value={period.from} onChange={(e) => set("from")(e.target.value)} />
          to
          <input type="date" aria-label="To" value={period.to} onChange={(e) => set("to")(e.target.value)} />
        </span>
      )}
    </>
  );
}
