// The list used everywhere there are many rows: sortable columns, and a filter on each one.
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { type Category, day, iso, money } from "./api";
import { num } from "./parts";
import { periodOf } from "./periods";

export type Id = number | string;
/** One column's filter. `a` and `b` are what was typed, and `ids` what was ticked. */
interface Cond {
  op: string;
  a?: string;
  b?: string;
  ids?: Id[];
  way?: "in" | "out";
}
export type Filters = Record<string, Cond | undefined>;
export interface Sort {
  by: string;
  down: boolean;
}
/** With `kids`, ticking it ticks everything inside. */
interface Choice {
  id: Id;
  label: string;
  kids?: Id[];
}
export interface Column<R> {
  key: string;
  label: ReactNode;
  width: string;
  cell: (r: R, index: number) => ReactNode;
  /** Leave out for a column with nothing to filter, such as a button. */
  kind?: "text" | "number" | "date" | "choice";
  /** What to filter and sort by when the rows are already loaded. */
  value?: (r: R) => string | number;
  choices?: Choice[];
  /** For numbers that aren't money moving: above and below zero sort and filter as they are, and `show` writes them. */
  show?: (n: number) => string;
}

const OPS: Record<NonNullable<Column<unknown>["kind"]>, [string, string][]> = {
  text: [
    ["contains", "Contains"],
    ["excludes", "Doesn't contain"],
    ["is", "Is exactly"],
    ["starts", "Starts with"],
  ],
  number: [
    ["over", "Greater than"],
    ["least", "At least"],
    ["under", "Less than"],
    ["most", "At most"],
    ["is", "Equal to"],
    ["between", "Between"],
  ],
  date: [
    ["between", "Between"],
    ["is", "On"],
    ["after", "After"],
    ["before", "Before"],
  ],
  choice: [
    ["is", "Is any of"],
    ["not", "Is none of"],
  ],
};

// ---------- what a filter means ----------

type Range<T> = { from?: T; to?: T };
function range<T extends string | number>(
  c: Cond,
  a: T | undefined,
  b: T | undefined,
  next: (v: T, by: number) => T,
): Range<T> {
  if (c.op === "between") return a !== undefined && b !== undefined && a > b ? { from: b, to: a } : { from: a, to: b };
  if (a === undefined) return {};
  return (
    {
      is: { from: a, to: a },
      over: { from: next(a, 1) },
      after: { from: next(a, 1) },
      least: { from: a },
      under: { to: next(a, -1) },
      before: { to: next(a, -1) },
      most: { to: a },
    }[c.op] ?? {}
  );
}
/** Both ends count as inside. Sizes ignore the sign, so money out over $3,000 is found by typing 3000. */
export const sizes = (c: Cond, signed = false) => {
  const read = (s?: string) => {
    const n = num(s ?? "");
    return n === undefined || Number.isNaN(n) ? undefined : signed ? n : Math.abs(n);
  };
  return range(c, read(c.a), read(c.b), (v, by) => Math.round(v * 100 + by) / 100);
};
export const dates = (c: Cond) =>
  range(c, c.a || undefined, c.b || undefined, (v, by) => {
    const d = new Date(`${v}T00:00`);
    d.setDate(d.getDate() + by);
    return iso(d);
  });

/** What the filter says in a few words, or null when it doesn't do anything yet. */
function words(column: Column<any>, c: Cond | undefined): string | null {
  if (!c) return null;
  if (column.kind === "text") return textWords(c);
  if (column.kind === "choice") return choiceWords(column.choices ?? [], c);
  const way = c.way && { in: "In", out: "Out" }[c.way];
  const said = rangeWords(column, c);
  if (way && said) return `${way}, ${said.charAt(0).toLowerCase()}${said.slice(1)}`;
  return said ?? way ?? null;
}
function textWords(c: Cond) {
  const text = c.a?.trim();
  return text ? `${{ contains: "Has", excludes: "Not", is: "Is", starts: "Starts" }[c.op]} "${text}"` : null;
}
function choiceWords(choices: Choice[], c: Cond) {
  if (!c.ids?.length) return null;
  const [first = "?", ...others] = choices.filter((x) => !x.kids && c.ids!.includes(x.id)).map((x) => x.label);
  return `${c.op === "not" ? "Not " : ""}${first}${others.length ? ` +${others.length}` : ""}`;
}
/** For dates and amounts. */
function rangeWords({ kind, show: plain }: Column<any>, c: Cond) {
  const number = kind === "number";
  const show = (v: string | number) => {
    if (!number) return day(String(v));
    return plain ? plain(Number(v)) : money(Number(v)).replace(/\.00$/, "");
  };
  const { from, to }: Range<string | number> = number ? sizes(c, !!plain) : dates(c);
  if (from === undefined && to === undefined) return null;
  if (from !== undefined && to !== undefined) return from === to ? show(from) : `${show(from)} to ${show(to)}`;
  if (c.op === "between") return from !== undefined ? `From ${show(from)}` : `Up to ${show(to!)}`;
  // Says what was typed, since "over 100" starts from 100.01.
  const typed = number ? num(c.a ?? "")! : c.a!;
  const how = { over: "Over", least: "At least", under: "Under", most: "At most", after: "After", before: "Before" }[
    c.op
  ];
  return `${how} ${show(typeof typed === "number" && !plain ? Math.abs(typed) : typed)}`;
}
export const active = (columns: Column<any>[], f: Filters) => columns.filter((c) => words(c, f[c.key]) !== null);

function passes({ kind, show }: Column<any>, c: Cond, v: string | number): boolean {
  if (kind === "text") {
    const a = c.a!.trim().toLowerCase(),
      s = String(v).toLowerCase();
    return c.op === "is" ? s === a : c.op === "starts" ? s.startsWith(a) : s.includes(a) === (c.op === "contains");
  }
  if (kind === "choice") return c.ids!.includes(v) === (c.op === "is");
  if (kind === "date" && !v) return false;
  if (c.way && Number(v) > 0 !== (c.way === "in")) return false;
  const x = kind === "number" ? (show ? Number(v) : Math.abs(Number(v))) : String(v).slice(0, 10),
    { from, to }: Range<string | number> = kind === "number" ? sizes(c, !!show) : dates(c);
  return (from === undefined || x >= from) && (to === undefined || x <= to);
}
/** Filters and sorts rows that are already loaded. */
export function sift<R>(rows: R[], columns: Column<R>[], f: Filters, sort: Sort | null): R[] {
  const on = active(columns, f),
    by = sort && columns.find((c) => c.key === sort.by);
  const out = rows.filter((r) => on.every((c) => passes(c, f[c.key]!, c.value!(r))));
  if (!by) return out;
  const key = (r: R) => {
    const v = by.value!(r);
    return by.kind === "number" && !by.show ? Math.abs(Number(v)) : v;
  };
  return out.sort((x, y) => {
    const [a, b] = [key(x), key(y)];
    return (
      (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b))) *
      (sort!.down ? -1 : 1)
    );
  });
}

/** Every category under its group. */
export const categoryChoices = (all: Category[]): Choice[] =>
  all
    .filter((g) => !g.parent_id)
    .flatMap((g) => {
      const kids = all.filter((c) => c.parent_id === g.id);
      return [
        { id: g.id, label: g.name, kids: kids.map((c) => c.id) },
        ...kids.map((c) => ({ id: c.id, label: c.name })),
      ];
    });

// ---------- the filter under a heading ----------

interface FilterBoxProps {
  column: Column<any>;
  cond: Cond;
  set: (c: Cond | undefined) => void;
  close: () => void;
}
type Put = (x: Partial<Cond>) => void;

function FilterBox({ column: c, cond, set, close }: FilterBoxProps) {
  const put: Put = (x) => set({ ...cond, ...x });
  const enter = (e: KeyboardEvent) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    close();
  };
  const clear = () => {
    set(undefined);
    close();
  };
  return (
    <div className="in-filter" onKeyDown={enter}>
      <select aria-label="How to compare" value={cond.op} onChange={(e) => put({ op: e.target.value })}>
        {OPS[c.kind!].map(([op, label]) => (
          <option key={op} value={op}>
            {label}
          </option>
        ))}
      </select>
      {c.kind === "choice" ? (
        <Choices choices={c.choices ?? []} cond={cond} put={put} />
      ) : (
        <div className="row">
          <ValueInput kind={c.kind} which="a" cond={cond} put={put} />
          {cond.op === "between" && (
            <>
              and
              <ValueInput kind={c.kind} which="b" cond={cond} put={put} />
            </>
          )}
        </div>
      )}
      {c.kind === "number" && !c.show && <WaySelect cond={cond} put={put} />}
      {c.kind === "date" && <QuickDates put={put} />}
      <div className="row">
        <button type="button" className="btn quiet small" onClick={clear}>
          Clear
        </button>
        <span className="grow" />
        <button type="button" className="btn small" onClick={close}>
          Done
        </button>
      </div>
    </div>
  );
}

function Choices({ choices, cond, put }: { choices: Choice[]; cond: Cond; put: Put }) {
  const [find, setFind] = useState("");
  const ids = new Set(cond.ids);
  const tick = (x: Choice, on: boolean) => {
    for (const id of [x.id, ...(x.kids ?? [])]) {
      if (on) ids.add(id);
      else ids.delete(id);
    }
    put({ ids: [...ids] });
  };
  // A match brings its group along, and a matching group brings everything inside it.
  const hit = (x?: Choice) => !!x && x.label.toLowerCase().includes(find.trim().toLowerCase());
  const near = (x: Choice) =>
    x.kids ? choices.some((k) => x.kids!.includes(k.id) && hit(k)) : hit(choices.find((g) => g.kids?.includes(x.id)));
  const shown = choices.filter((x) => hit(x) || near(x));
  return (
    <>
      <input
        autoFocus
        type="search"
        placeholder="Find"
        aria-label="Find in this list"
        value={find}
        onChange={(e) => setFind(e.target.value)}
      />
      <div className="choices">
        {shown.map((x) => (
          <label key={x.id} className={x.kids ? "check strong" : "check"}>
            <input
              type="checkbox"
              checked={x.kids?.length ? x.kids.every((k) => ids.has(k)) : ids.has(x.id)}
              onChange={(e) => tick(x, e.target.checked)}
            />
            <span className="cut">{x.label}</span>
          </label>
        ))}
        {!shown.length && <p className="dim">Nothing matches.</p>}
      </div>
    </>
  );
}

/** `which` is the only or smallest value, or the largest one. */
function ValueInput({ kind, which, cond, put }: { kind: Column<any>["kind"]; which: "a" | "b"; cond: Cond; put: Put }) {
  const first = which === "a";
  const common = {
    autoFocus: first,
    value: cond[which] ?? "",
    onChange: (e: ChangeEvent<HTMLInputElement>) => put({ [which]: e.target.value }),
  };
  if (kind === "date") return <input type="date" aria-label={first ? "Date" : "Last date"} {...common} />;
  return (
    <input
      inputMode={kind === "number" ? "decimal" : undefined}
      placeholder={kind === "number" ? "0.00" : "Type to filter"}
      aria-label={first ? "Value" : "Largest"}
      {...common}
    />
  );
}

const WaySelect = ({ cond, put }: { cond: Cond; put: Put }) => (
  <select
    aria-label="Direction"
    value={cond.way ?? ""}
    onChange={(e) => put({ way: (e.target.value || undefined) as Cond["way"] })}
  >
    <option value="">Money in or out</option>
    <option value="out">Money out</option>
    <option value="in">Money in</option>
  </select>
);

const QUICK = [
  ["this-month", "This month"],
  ["last-month", "Last month"],
  ["this-year", "This year"],
  ["last-year", "Last year"],
] as const;
function QuickDates({ put }: { put: Put }) {
  const pick = (period: (typeof QUICK)[number][0]) => {
    const { from, to } = periodOf(period);
    put({ op: "between", a: from, b: to });
  };
  return (
    <div className="quick">
      {QUICK.map(([period, label]) => (
        <button key={period} type="button" className="btn small" onClick={() => pick(period)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function FilterCell({
  column: c,
  cond,
  set,
}: {
  column: Column<any>;
  cond?: Cond;
  set: (c: Cond | undefined) => void;
}) {
  const id = useId(),
    box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const said = words(c, cond),
    name = typeof c.label === "string" ? c.label.toLowerCase() : c.key;
  return (
    <div className="filter">
      <button
        type="button"
        popoverTarget={id}
        className={said ? "on" : undefined}
        aria-label={said ? `Filter on ${name}: ${said}` : `Filter by ${name}`}
        title={said ?? undefined}
      >
        <svg viewBox="0 0 12 12" aria-hidden>
          <path
            d="M1.5 2h9L7 6.3V10L5 9V6.3z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
        </svg>
        <span className="cut">{said ?? "Filter"}</span>
      </button>
      <div id={id} ref={box} popover="auto" className="pop" onToggle={(e) => setOpen(e.newState === "open")}>
        {open && (
          <FilterBox
            column={c}
            cond={cond ?? { op: OPS[c.kind!][0][0] }}
            set={set}
            close={() => box.current?.hidePopover()}
          />
        )}
      </div>
    </div>
  );
}

// ---------- the grid ----------

const HEAD = 66,
  ROW = 36;
interface Props<R> {
  columns: Column<R>[];
  rows: R[];
  id: (r: R) => Id;
  filters: Filters;
  setFilters: (f: Filters) => void;
  sort: Sort | null;
  setSort: (s: Sort) => void;
  /** The row the keyboard is on. It stays in view. */
  at?: number;
  chosen?: (r: R, index: number) => boolean;
  onClick?: (e: MouseEvent, index: number) => void;
  onDoubleClick?: (r: R) => void;
  onNearEnd?: () => void;
  empty?: ReactNode;
  /** For a grid inside a page or dialog. It grows with its rows, up to this many pixels or, with "fit", up to the room there is. */
  height?: number | "fit";
}
export function Grid<R>({
  columns,
  rows,
  id,
  filters,
  setFilters,
  sort,
  setSort,
  at,
  chosen,
  onClick,
  onDoubleClick,
  onNearEnd,
  empty,
  height,
}: Props<R>) {
  const box = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => box.current,
    estimateSize: () => ROW,
    overscan: 12,
    scrollMargin: HEAD,
    scrollPaddingStart: HEAD,
  });
  const items = v.getVirtualItems(),
    last = items.at(-1)?.index ?? 0;
  useEffect(() => {
    if (last > rows.length - 60) onNearEnd?.();
  }, [last, rows.length, onNearEnd]);
  useEffect(() => {
    if (at !== undefined && at < rows.length) v.scrollToIndex(at);
  }, [at]);
  // A different question starts from the top.
  useEffect(() => {
    box.current?.scrollTo(0, 0);
  }, [filters, sort]);
  const grid = { gridTemplateColumns: columns.map((c) => c.width).join(" ") };
  const turn = (c: Column<R>) =>
    setSort({ by: c.key, down: sort?.by === c.key ? !sort.down : c.kind === "number" || c.kind === "date" });
  return (
    <div
      className="grid"
      ref={box}
      style={
        height === "fit"
          ? { flex: "0 1 auto" }
          : height
            ? { flex: "none", height: Math.min(height, HEAD + Math.max(rows.length, 2) * ROW + 2) }
            : undefined
      }
    >
      <div className="ghead" style={grid}>
        {columns.map((c) => (
          <div key={c.key} className={c.kind === "number" ? "num" : undefined}>
            {c.kind ? (
              <button
                type="button"
                className="by"
                aria-label={`Sort by ${typeof c.label === "string" ? c.label.toLowerCase() : c.key}`}
                onClick={() => turn(c)}
              >
                {c.label}
                {sort?.by === c.key && <span aria-hidden>{sort.down ? "\u2193" : "\u2191"}</span>}
              </button>
            ) : (
              c.label
            )}
          </div>
        ))}
        {columns.map((c) =>
          c.kind ? (
            <FilterCell
              key={c.key}
              column={c}
              cond={filters[c.key]}
              set={(x) => setFilters({ ...filters, [c.key]: x })}
            />
          ) : (
            <span key={c.key} />
          ),
        )}
      </div>
      {!rows.length && empty && (
        <p className="dim" style={{ padding: "14px 22px" }}>
          {empty}
        </p>
      )}
      <div style={{ height: v.getTotalSize(), position: "relative" }}>
        {items.map(({ index, start }) => {
          const r = rows[index];
          return (
            r && (
              <div
                key={id(r)}
                className="tx"
                aria-selected={chosen?.(r, index) ?? false}
                style={{ ...grid, transform: `translateY(${start - HEAD}px)` }}
                onClick={onClick && ((e) => onClick(e, index))}
                onDoubleClick={onDoubleClick && (() => onDoubleClick(r))}
              >
                {columns.map((c) => (
                  <div key={c.key} className={c.kind === "number" ? "num" : "cut"}>
                    {c.cell(r, index)}
                  </div>
                ))}
              </div>
            )
          );
        })}
      </div>
    </div>
  );
}
