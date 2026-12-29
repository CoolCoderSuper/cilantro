// A report put together from a sentence: show this, by that, for a period.
import { useEffect, useState } from "react";
import { money, write } from "../../api";
import { Chart, type Series } from "../../chart";
import { Field, FormDialog } from "../../parts";
import { PeriodSelect } from "../../periods";
import {
  type By,
  type Cell,
  type Desk,
  type Every,
  type Key,
  type Line,
  type Saved,
  type Show,
  type Spec,
  type Table,
  headings,
  minus,
  naming,
  plain,
  sum,
  useTable,
  valuesFor,
} from "./model";
import { Head, Lines } from "./shared";

const NEW: Spec = { show: "out", by: "category", every: "month" };

/** What each kind of row is called, for one and for a heading. */
const ROWS: Record<By, [string, string]> = {
  category: ["category", "Categories"],
  group: ["group", "Groups"],
  payee: ["shop", "Shops"],
  account: ["account", "Accounts"],
};
const wordFor = (s: Spec) => (s.by === "payee" && s.show === "in" ? ["source", "Sources"] : ROWS[s.by]);

function nameFor(s: Spec) {
  if (s.only) return `${s.only} by ${s.every}`;
  return `${s.show === "out" ? "Spending" : "Money in"} by ${wordFor(s)[0]} and ${s.every}`;
}
const sameSpec = (a: Spec, b: Spec) =>
  a.show === b.show && a.by === b.by && a.every === b.every && (a.only ?? null) === (b.only ?? null);

function seriesFor(spec: Spec, t: Table): Series[] {
  const all = totalsFor(spec, t);
  if (!spec.only) return [{ name: spec.show === "out" ? "Spent" : "Came in", color: "var(--s1)", values: all }];
  const mine = valuesFor(t, spec.only);
  return [
    { name: spec.only, color: "var(--s1)", values: mine },
    { name: "Everything else", color: "var(--rest)", values: minus(all, mine) },
  ];
}
const totalsFor = (spec: Spec, t: Table) => (spec.show === "out" ? t.money_out : t.money_in);

export function Sentence({ saved, desk, onSql }: { saved?: Saved; desk: Desk; onSql?: () => void }) {
  const [spec, setSpec] = useState<Spec>(saved?.spec ?? NEW);
  const [bar, setBar] = useState<number | null>(null);
  const [named, setNamed] = useState(false);
  const { from, to } = desk.period;
  const t = useTable({ from, to, show: spec.show, by: spec.by, every: spec.every });
  useEffect(() => setBar(null), [from, to]);

  const change = (x: Partial<Spec>) => {
    setSpec({ ...spec, ...x });
    setBar(null);
  };
  const saveChanges = () =>
    write("report_save", { id: saved!.id, name: saved!.name, description: saved!.description, spec });
  const heads = t ? headings(t.columns, spec.every) : [];
  const csv = () => {
    if (!t) return [];
    const all = totalsFor(spec, t);
    return [
      [wordFor(spec)[1], ...heads, "Total"],
      ...t.rows.map((r) => [r.name, ...r.values, sum(r.values)]),
      ["Total", ...all, sum(all)],
    ];
  };

  return (
    <>
      <Head k={saved?.id} name={saved?.name ?? "New report"} desk={desk} csv={csv}>
        {onSql && (
          <button className="btn quiet" onClick={onSql}>
            Use SQL instead
          </button>
        )}
        {saved && (
          <button className="btn" onClick={() => setNamed(true)}>
            Edit
          </button>
        )}
        {saved && !sameSpec(saved.spec!, spec) && (
          <button className="btn go" onClick={() => void saveChanges()}>
            Save changes
          </button>
        )}
        {!saved && (
          <button className="btn go" onClick={() => setNamed(true)}>
            Save this report
          </button>
        )}
      </Head>
      <SpecWords spec={spec} desk={desk} onChange={change} />
      <div className="body">
        {t && (
          <Chart
            kind="bar"
            bare
            stacked
            height={190}
            labels={heads}
            series={seriesFor(spec, t)}
            picked={bar}
            onPick={(i) => setBar(bar === i ? null : i)}
          />
        )}
        <div className="cols even">
          <Shares t={t} spec={spec} bar={bar} onPick={(only) => setSpec({ ...spec, only })} />
          <section>{t && <Behind t={t} spec={spec} bar={bar} onClear={() => change({ only: undefined })} />}</section>
        </div>
      </div>
      {named && <NameDialog saved={saved} spec={spec} onClose={() => setNamed(false)} onSaved={desk.go} />}
    </>
  );
}

/** The sentence itself, with a choice in each gap. */
function SpecWords({ spec, desk, onChange }: { spec: Spec; desk: Desk; onChange: (x: Partial<Spec>) => void }) {
  const inWords = (label: string) => {
    const lower = label.toLowerCase();
    return label.startsWith("Last ") && /\d/.test(label) ? `the ${lower}` : lower;
  };
  return (
    <div className="say">
      Show{" "}
      <select
        aria-label="Show"
        value={spec.show}
        onChange={(e) => onChange({ show: e.target.value as Show, only: undefined })}
      >
        <option value="out">spending</option>
        <option value="in">money in</option>
      </select>{" "}
      by{" "}
      <select aria-label="By" value={spec.by} onChange={(e) => onChange({ by: e.target.value as By, only: undefined })}>
        {(Object.keys(ROWS) as By[]).map((by) => (
          <option key={by} value={by}>
            {wordFor({ ...spec, by })[0]}
          </option>
        ))}
      </select>{" "}
      for <PeriodSelect period={desk.period} setPeriod={desk.setPeriod} words={inWords} /> in{" "}
      <select aria-label="In" value={spec.every} onChange={(e) => onChange({ every: e.target.value as Every })}>
        <option value="week">weeks</option>
        <option value="month">months</option>
        <option value="year">years</option>
      </select>
    </div>
  );
}

interface SharesProps {
  t?: Table;
  spec: Spec;
  bar: number | null;
  onPick: (only: string | undefined) => void;
}
/** Every row with its share of the largest one, for the picked bar or the whole period. */
function Shares({ t, spec, bar, onPick }: SharesProps) {
  const value = (r: Line) => (bar === null ? sum(r.values) : r.values[bar]);
  const list = (t?.rows ?? [])
    .map((r) => ({ ...r, value: value(r) }))
    .filter((r) => r.value !== 0)
    .sort((a, b) => b.value - a.value);
  const top = Math.max(1, ...list.map((r) => r.value));
  return (
    <section>
      <header className="line">
        <h2>{wordFor(spec)[1]}</h2>
        <span className="grow" />
        <span>{money(sum(list.map((r) => r.value)))}</span>
      </header>
      {t && !list.length && <p className="dim">Nothing in this period.</p>}
      {list.map((r) => {
        const on = (spec.only ?? undefined) === r.name;
        return (
          <button
            key={`${r.group}/${r.name}`}
            type="button"
            className="share"
            aria-pressed={on}
            onClick={() => onPick(on ? undefined : r.name)}
          >
            <span className="cut">{r.name}</span>
            <span>{plain(r.value)}</span>
            <i style={{ width: `${Math.max(0, r.value / top) * 100}%` }} />
          </button>
        );
      })}
    </section>
  );
}

/** The transactions behind what's picked. */
function Behind({ t, spec, bar, onClear }: { t: Table; spec: Spec; bar: number | null; onClear: () => void }) {
  const picked = bar === null ? null : t.columns[bar],
    only = spec.only ?? undefined;
  const { from, to } = picked ?? t;
  const cell: Cell = { from, to, show: spec.show, ...(only && { by: spec.by, name: only }), label: "" };
  const when = picked && naming(picked, headings(t.columns, spec.every)[bar!], spec.every);
  return (
    <Lines cell={cell}>
      {(_, amount) => (
        <header className="line">
          <h2 className="cut">
            {only ?? "All transactions"}
            {when && `, ${when}`}
          </h2>
          {(only || picked) && (
            <button type="button" className="btn quiet small" onClick={onClear}>
              Clear
            </button>
          )}
          <span className="grow" />
          <span>{money(amount)}</span>
        </header>
      )}
    </Lines>
  );
}

interface NameDialogProps {
  saved?: Saved;
  spec: Spec;
  onClose: () => void;
  onSaved: (k: Key) => void;
}
function NameDialog({ saved, spec, onClose, onSaved }: NameDialogProps) {
  const [name, setName] = useState(saved?.name ?? nameFor(spec));
  const [about, setAbout] = useState(saved?.description ?? "");
  const [board, setBoard] = useState(true);
  const save = async () => {
    const r = await write("report_save", {
      id: saved?.id,
      name,
      description: about || undefined,
      spec: saved?.spec ?? spec,
      on_dashboard: saved ? undefined : board,
    });
    if (r && !saved) onSaved(r.id);
    return r;
  };
  const removed = () => {
    onClose();
    onSaved("dashboard");
  };
  return (
    <FormDialog
      title={saved ? "Edit report" : "Save this report"}
      action="Save"
      onClose={onClose}
      onSave={save}
      extra={saved && <DeleteReport id={saved.id} onDone={removed} />}
    >
      <div className="form">
        <Field wide label="Name">
          <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field wide label="Description">
          <input value={about} onChange={(e) => setAbout(e.target.value)} placeholder="Optional" />
        </Field>
        {!saved && (
          <label className="check wide">
            <input type="checkbox" checked={board} onChange={(e) => setBoard(e.target.checked)} />
            Put it on the dashboard
          </label>
        )}
      </div>
    </FormDialog>
  );
}

export function DeleteReport({ id, onDone }: { id: number; onDone: () => void }) {
  const remove = async () => {
    if (await write("report_delete", { id })) onDone();
  };
  return (
    <button type="button" className="btn bad" onClick={() => void remove()}>
      Delete
    </button>
  );
}
