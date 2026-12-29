import { useMemo, useState } from "react";
import { type Change, iso, useRead, write } from "../api";
import { type Column, type Filters, Grid, type Sort, active, sift } from "../grid";

// Times are stored in UTC.
const time = (s: string) => new Date(/Z$|[+-]\d\d:\d\d$/.test(s) ? s : `${s.replace(" ", "T")}Z`);
const when = (d: Date) =>
  d.toLocaleString("en-CA", {
    year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
const who = (c: Change) => (c.actor === "you" ? "You" : c.actor);

export function History() {
  const [agent, setAgent] = useState(false);
  const [filters, setFilters] = useState<Filters>({});
  const [sort, setSort] = useState<Sort>({ by: "when", down: true });
  const all = useRead<{ changes: Change[] }>("history_list", { limit: 100_000 }).data?.changes;
  const columns = useMemo(
    (): Column<Change>[] => [
      // The day in local time to filter by, then the time and the order they happened in to sort by.
      {
        key: "when",
        label: "When",
        kind: "date",
        width: "176px",
        value: (c) => {
          const d = time(c.at);
          return `${iso(d)} ${d.toTimeString().slice(0, 8)} ${String(c.id).padStart(9, "0")}`;
        },
        cell: (c) => <span className="dim">{when(time(c.at))}</span>,
      },
      {
        key: "who",
        label: "Who",
        kind: "choice",
        width: "minmax(0, 150px)",
        value: who,
        choices: [...new Set(["You", ...(all ?? []).map(who)])].map((n) => ({ id: n, label: n })),
        cell: (c) =>
          c.actor === "you" ? (
            <span className="dim">You</span>
          ) : (
            <span className="tag on">
              <span className="cut">{c.actor}</span>
            </span>
          ),
      },
      {
        key: "change",
        label: "Change",
        kind: "text",
        width: "minmax(0, 1fr)",
        value: (c) => c.summary,
        cell: (c) => (
          <span className={c.undone_by ? "dim" : undefined} title={c.summary}>
            {c.summary}
          </span>
        ),
      },
      {
        key: "act",
        label: null,
        width: "76px",
        cell: (c) =>
          c.undone_by ? (
            <span className="dim">Undone</span>
          ) : (
            <button className="btn quiet small" onClick={() => void write("undo", { change_id: c.id })}>
              {c.undoes ? "Redo" : "Undo"}
            </button>
          ),
      },
    ],
    [all],
  );
  const rows = useMemo(
    () =>
      sift(
        (all ?? []).filter((c) => !agent || c.actor !== "you"),
        columns,
        filters,
        sort,
      ),
    [all, agent, columns, filters, sort],
  );
  if (!all) return null;
  return (
    <>
      <header className="head">
        <h1>History</h1>
        <label className="check dim">
          <input type="checkbox" checked={agent} onChange={(e) => setAgent(e.target.checked)} />
          Only changes by agents
        </label>
      </header>
      <Grid
        columns={columns}
        rows={rows}
        id={(c) => c.id}
        filters={filters}
        setFilters={setFilters}
        sort={sort}
        setSort={setSort}
        empty={
          active(columns, filters).length
            ? "Nothing matches."
            : agent
              ? "No agent has changed anything yet."
              : "Changes you and your agent make will be listed here, and each one can be undone."
        }
      />
    </>
  );
}
