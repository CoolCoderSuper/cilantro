// What each report looks like as a card on the dashboard.
import { money, month, sentence } from "../../api";
import { Chart } from "../../chart";
import type { Span } from "../../periods";
import {
  type By,
  type Cell,
  type Desk,
  type Key,
  type Saved,
  type Spec,
  type Table,
  groupsOf,
  headings,
  plain,
  sum,
  useTable,
  useWorth,
  valuesFor,
} from "./model";
import { ResultChart, canChart, numeric, show, useRun } from "./sql";

/** Opens a report, at one of its numbers when a cell is given. */
export type Open = (k: Key, cell?: Cell) => void;
interface CardProps {
  desk: Desk;
  open: Open;
}
const HEIGHT = 150;

/** One month on its own is clearer in weeks. */
export function pace({ from, to }: Span) {
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  return days <= 45 ? "week" : "month";
}

export function Card({ k, saved, desk, open }: CardProps & { k: Key; saved?: Saved }) {
  if (saved?.spec) return <SpecCard saved={saved} spec={saved.spec} desk={desk} open={open} />;
  if (saved) return <SqlCard saved={saved} desk={desk} open={open} />;
  if (k === "net_worth") return <WorthCard desk={desk} open={open} />;
  return <StandardCard k={k as string} desk={desk} open={open} />;
}

const Figure = ({ n }: { n: number }) => <div className="figure">{money(n)}</div>;

/** A line on a card. With somewhere to go, it opens the report at that number. */
function Mini({
  name,
  value,
  look = "",
  onClick,
}: {
  name: string;
  value: string;
  look?: string;
  onClick?: () => void;
}) {
  const words = (
    <>
      <span className="cut">{name}</span>
      <span>{value}</span>
    </>
  );
  if (!onClick) return <div className={`mini ${look}`}>{words}</div>;
  return (
    <button type="button" className={`mini ${look}`} onClick={onClick}>
      {words}
    </button>
  );
}

// ---------- built in reports ----------

function StandardCard({ k, desk, open }: CardProps & { k: string }) {
  const { from, to } = desk.period,
    every = pace(desk.period);
  const income = k === "income_by_source",
    shop = k === "spending_by_shop";
  const t = useTable({ from, to, every, show: income ? "in" : "out", by: income || shop ? "payee" : "category" });
  if (!t) return null;

  const jump = (name: string, by: By, group?: string | null) => () =>
    open(k, {
      from: t.from,
      to: t.to,
      show: "out",
      by,
      name,
      ...(group && { group }),
      label: `${name}, the whole period`,
    });
  const bars = {
    kind: "bar",
    bare: true,
    height: HEIGHT,
    labels: headings(t.columns, every),
    onPick: () => open(k),
  } as const;
  const came = { color: "var(--s1)", values: t.money_in };

  if (k === "income_and_spending") return <Overview t={t} jump={jump} onRest={() => open(k)} />;
  if (k === "in_and_out") {
    const went = { name: "Money out", color: "var(--s2)", values: t.money_out };
    return <Chart {...bars} series={[{ name: "Money in", ...came }, went]} />;
  }
  if (income)
    return (
      <>
        <Figure n={sum(t.money_in)} />
        <Chart {...bars} series={[{ name: "Came in", ...came }]} />
      </>
    );
  return (
    <>
      <Figure n={sum(t.money_out)} />
      {t.rows.slice(0, 5).map((r) => (
        <Mini
          key={`${r.group}/${r.name}`}
          name={r.name}
          value={plain(sum(r.values))}
          onClick={jump(r.name, shop ? "payee" : "category", r.group)}
        />
      ))}
    </>
  );
}

/** Money in, money out, and the four largest groups. */
function Overview({ t, jump, onRest }: { t: Table; jump: (name: string, by: By) => () => void; onRest: () => void }) {
  const groups = groupsOf(t.rows)
    .map((g) => ({ name: g.name, total: sum(g.values) }))
    .sort((a, b) => b.total - a.total);
  const rest = groups.slice(4);
  return (
    <>
      <Mini look="strong" name="Money in" value={plain(sum(t.money_in))} />
      <Mini look="strong" name="Money out" value={plain(sum(t.money_out))} />
      {groups.slice(0, 4).map((g) => (
        <Mini key={g.name} look="inner" name={g.name} value={plain(g.total)} onClick={jump(g.name, "group")} />
      ))}
      {rest.length > 0 && (
        <Mini look="inner" name="Other" value={plain(sum(rest.map((g) => g.total)))} onClick={onRest} />
      )}
      <Mini look="strong" name="Left over" value={plain(sum([...t.money_in, ...t.money_out.map((v) => -v)]))} />
    </>
  );
}

function WorthCard({ desk, open }: CardProps) {
  const { from, to } = desk.period;
  const data = useWorth({ from, to });
  if (!data) return null;
  return (
    <>
      <Figure n={data.net} />
      {data.points.length > 1 && (
        <Chart
          kind="line"
          bare
          height={HEIGHT}
          dates={data.points.map((p) => p.date)}
          labels={data.points.map((p) => month(p.date))}
          onPick={() => open("net_worth")}
          series={[{ name: "Net worth", color: "var(--s1)", values: data.points.map((p) => p.net) }]}
        />
      )}
    </>
  );
}

// ---------- saved reports ----------

function SpecCard({ saved, spec, desk, open }: CardProps & { saved: Saved; spec: Spec }) {
  const { from, to } = desk.period;
  const t = useTable({ from, to, show: spec.show, by: spec.by, every: spec.every });
  if (!t) return null;
  const out = spec.show === "out";
  const all = out ? t.money_out : t.money_in;
  const values = spec.only ? valuesFor(t, spec.only) : all;
  return (
    <>
      <Figure n={sum(values)} />
      <Chart
        kind="bar"
        bare
        height={HEIGHT}
        labels={headings(t.columns, spec.every)}
        onPick={() => open(saved.id)}
        series={[{ name: spec.only ?? (out ? "Spent" : "Came in"), color: "var(--s1)", values }]}
      />
    </>
  );
}

function SqlCard({ saved, desk, open }: CardProps & { saved: Saved }) {
  const { data, error } = useRun(saved, desk.period);
  if (error) return <p className="note bad">{sentence(String(error))}</p>;
  if (!data) return null;
  const go = () => open(saved.id);
  return (
    <>
      {!saved.follows_period && <p className="hint">Its own dates</p>}
      {!data.rows.length && <p className="dim">Nothing in this period.</p>}
      {data.rows.length > 0 && canChart(data, saved.chart) && (
        <button type="button" className="through" aria-label={`Open ${saved.name}`} onClick={go}>
          <ResultChart result={data} chart={saved.chart} height={HEIGHT} />
        </button>
      )}
      {!canChart(data, saved.chart) && firstLines(data).map((l, i) => <Mini key={i} {...l} onClick={go} />)}
    </>
  );
}

/** For a table, the first words and the last number say the most. */
function firstLines(data: NonNullable<ReturnType<typeof useRun>["data"]>) {
  const numbers = numeric(data),
    [first] = data.rows;
  const words = data.columns.findIndex((_, i) => !numbers.includes(i) && !/^\d{4}-/.test(String(first?.[i])));
  const name = Math.max(0, words),
    value = numbers.at(-1) ?? data.columns.length - 1;
  return data.rows.slice(0, 5).map((row) => ({ name: String(show(row[name])), value: String(show(row[value])) }));
}
