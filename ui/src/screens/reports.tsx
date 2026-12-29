// The Reports page: every report down the side, with the dashboard first.
import { useState } from "react";
import { useRead, write } from "../api";
import { useKeys } from "../parts";
import { type Period, periodOf } from "../periods";
import type { Open } from "./report/cards";
import { Dashboard, type Standard } from "./report/dashboard";
import type { Cell, Desk, Key, Saved } from "./report/model";
import { Sentence } from "./report/sentence";
import { LinesPane, Star } from "./report/shared";
import { SqlDialog, SqlReport } from "./report/sql";
import { StandardReport } from "./report/standard";
import { NetWorth } from "./report/worth";

interface List {
  dashboard: Key[];
  standard: Standard[];
  reports: Saved[];
}

// Remembered while the app is open, so looking at another page doesn't lose your place.
const kept: { at: Key; period: Period } = { at: "dashboard", period: periodOf("12-months") };

export function Reports() {
  const [at, setAt] = useState<Key>(kept.at);
  const [period, setPeriod] = useState(kept.period);
  const [cell, setCell] = useState<Cell | null>(null);
  const [sql, setSql] = useState(false);
  Object.assign(kept, { at, period });
  const list = useRead<List>("report_list").data;
  useKeys({ Escape: () => setCell(null) });
  if (!list) return null;

  const pins = list.dashboard;
  const open: Open = (k, c) => {
    setAt(k);
    setCell(c ?? null);
  };
  const desk: Desk = {
    period,
    setPeriod: (p) => {
      setPeriod(p);
      setCell(null);
    },
    cell,
    setCell,
    go: open,
    pins,
    pin: (k) => void write("dashboard_set", { reports: pins.includes(k) ? pins.filter((x) => x !== k) : [...pins, k] }),
  };
  const standard = list.standard.find((s) => s.report === at);
  const saved = list.reports.find((r) => r.id === at);
  // A report can disappear while it's open, by undo or by an agent.
  const page = at === "new" || standard || saved ? at : "dashboard";
  const pane = cell && page !== "dashboard";

  return (
    <div className={pane ? "desk split-view" : "desk"}>
      <Shelf list={list} page={page} open={open} />
      <div className="mid">
        {page === "dashboard" && <Dashboard standard={list.standard} saved={list.reports} desk={desk} open={open} />}
        {page === "new" && <Sentence key="new" desk={desk} onSql={() => setSql(true)} />}
        {standard && page === "net_worth" && <NetWorth k="net_worth" name={standard.name} desk={desk} />}
        {standard && page !== "net_worth" && (
          <StandardReport key={page} k={standard.report} name={standard.name} desk={desk} />
        )}
        {saved?.spec && <Sentence key={page} saved={saved} desk={desk} />}
        {saved && !saved.spec && <SqlReport key={page} saved={saved} desk={desk} />}
      </div>
      {pane && <LinesPane cell={cell} onClose={() => setCell(null)} />}
      {sql && <SqlDialog desk={desk} onClose={() => setSql(false)} />}
    </div>
  );
}

interface Entry {
  k: Key;
  name: string;
  about: string | null;
}
function sectionsOf({ standard, reports }: List): [string, Entry[]][] {
  const sections = [...Map.groupBy(standard, (s) => s.section)].map(([name, list]): [string, Entry[]] => [
    name,
    list.map((s) => ({ k: s.report, name: s.name, about: s.description })),
  ]);
  if (reports.length)
    sections.push(["Your reports", reports.map((r) => ({ k: r.id, name: r.name, about: r.description }))]);
  return sections;
}

/** Every report by name, with a search. */
function Shelf({ list, page, open }: { list: List; page: Key; open: Open }) {
  const [text, setText] = useState("");
  const words = text.trim().toLowerCase();
  const matches = (r: Entry) => `${r.name} ${r.about ?? ""}`.toLowerCase().includes(words);
  const shown = sectionsOf(list)
    .map(([name, all]) => [name, all.filter(matches)] as const)
    .filter(([, some]) => some.length);
  const current = (k: Key) => (page === k ? "page" : undefined);
  return (
    <nav className="shelf" aria-label="Reports">
      <button aria-current={current("dashboard")} onClick={() => open("dashboard")}>
        Dashboard
      </button>
      <input
        type="search"
        placeholder="Find a report"
        aria-label="Find a report"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="all">
        {shown.map(([name, some]) => (
          <section key={name}>
            <h3>{name}</h3>
            {some.map((r) => (
              <button
                key={r.k}
                title={r.about ? `${r.name}. ${r.about}` : r.name}
                aria-current={current(r.k)}
                onClick={() => open(r.k)}
              >
                <span className="cut grow">{r.name}</span>
                {list.dashboard.includes(r.k) && <Star on />}
              </button>
            ))}
          </section>
        ))}
        {!shown.length && <p className="hint">No report has that name.</p>}
      </div>
      <button className="btn" onClick={() => open("new")}>
        New report
      </button>
    </nav>
  );
}
