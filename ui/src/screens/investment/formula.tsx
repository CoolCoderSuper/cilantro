// Growth by formula: the chart, and the dialog for writing one.
import { useEffect, useMemo, useState } from "react";
import { type Account, day, iso, money, month, run, sentence, write } from "../../api";
import { Chart } from "../../chart";
import { Field, FormDialog, num } from "../../parts";
import type { Formula, Mode, Params, Point } from "./model";

/** A formula to start from: its name, the formula, and its numbers. */
type Start = [string, string, Params];
interface ModeInfo {
  label: string;
  hint: string;
  vars: [string, string][];
  starts: Start[];
}

const MODES: Record<Mode, ModeInfo> = {
  per_deposit: {
    label: "Value each deposit on its own",
    hint: "The result is what one deposit is worth today. Cilantro adds them up.",
    vars: [
      ["deposit", "amount put in"],
      ["days", "days since"],
      ["months", "full months since"],
      ["years", "years since"],
    ],
    starts: [
      ["Compounds yearly", "deposit * (1 + rate) ^ years", { rate: 0.08 }],
      ["Simple interest", "deposit * (1 + rate * days / 365)", { rate: 0.08 }],
      ["Compounds monthly", "deposit * (1 + rate / 12) ^ months", { rate: 0.08 }],
    ],
  },
  monthly: {
    label: "Update the balance every month",
    hint: "Runs at each month end. The result is the new balance.",
    vars: [
      ["balance", "balance at month end"],
      ["avg_balance", "average that month"],
      ["min_balance", "lowest that month"],
      ["deposited", "total put in"],
      ["days", "days"],
      ["years", "years"],
    ],
    starts: [
      ["Interest on the average balance", "balance + avg_balance * rate / 12", { rate: 0.05 }],
      ["Growth minus a fee", "balance * (1 + rate / 12) - fee", { rate: 0.07, fee: 10 }],
    ],
  },
  daily: {
    label: "Update the balance every day",
    hint: "Runs once a day. The result is the new balance.",
    vars: [
      ["balance", "balance so far"],
      ["deposited", "total put in"],
      ["days", "days"],
      ["years", "years"],
    ],
    starts: [
      ["Daily interest", "balance * (1 + rate / 365)", { rate: 0.045 }],
      [
        "Better rate over a threshold",
        "balance * (1 + if(balance > 50000, high, low) / 365)",
        { low: 0.03, high: 0.045 },
      ],
    ],
  },
};

const DAY = 86_400_000;
export function Growth({ points, today }: { points: Point[]; today: string }) {
  const at = points.findIndex((p) => p.date >= today);
  const span = Date.parse(points.at(-1)!.date) - Date.parse(points[0].date);
  const label = points.length > 1 && span < 400 * DAY ? day : month;
  return (
    <Chart
      kind="line"
      dates={points.map((p) => p.date)}
      labels={points.map((p) => label(p.date))}
      mark={at > 0 && at < points.length - 1 ? { at, label: "Today" } : undefined}
      series={[
        { name: "Value", color: "var(--s1)", values: points.map((p) => p.value) },
        { name: "Put in", color: "var(--s2)", values: points.map((p) => p.deposited) },
      ]}
    />
  );
}

// ---------- the dialog ----------

/** A number's name and value as they're being typed. */
type Pair = [string, string];
const pairsOf = (params: Params) => Object.entries(params).map(([name, value]): Pair => [name, String(value)]);

/** What the formula would do, worked out again shortly after each change. */
function usePreview(mode: Mode, formula: string, params: Params, account_id?: number) {
  const [points, setPoints] = useState<Point[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const preview = async () => {
      try {
        const r = await run<{ points: Point[] }>("formula_preview", { mode, formula, params, account_id });
        if (!live) return;
        setPoints(r.points);
        setError("");
      } catch (e) {
        if (live) setError(sentence(String(e)));
      }
    };
    const timer = setTimeout(() => void preview(), 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [mode, formula, params, account_id]);
  return { points, error };
}

interface FormulaDialogProps {
  account: Account;
  now?: Formula;
  hasDeposits: boolean;
  onClose: () => void;
}
export function FormulaDialog({ account, now, hasDeposits, onClose }: FormulaDialogProps) {
  const [mode, setMode] = useState<Mode>(now?.mode ?? "per_deposit");
  const [formula, setFormula] = useState(now?.formula ?? MODES.per_deposit.starts[0][1]);
  const [pairs, setPairs] = useState(pairsOf(now?.params ?? MODES.per_deposit.starts[0][2]));
  const [from, setFrom] = useState(now?.effective_from ?? "");
  const params = useMemo(() => {
    const named = pairs.filter(([name]) => name.trim());
    return Object.fromEntries(named.map(([name, value]) => [name.trim(), num(value) ?? 0]));
  }, [pairs]);
  const { points, error } = usePreview(mode, formula, params, hasDeposits ? account.id : undefined);
  const info = MODES[mode];

  const use = ([, text, numbers]: Start) => {
    setFormula(text);
    setPairs(pairsOf(numbers));
  };
  const pickMode = (next: Mode) => {
    setMode(next);
    use(MODES[next].starts[0]);
  };
  const save = () =>
    write("formula_save", { account_id: account.id, mode, formula, params, effective_from: from || undefined });
  const remove = async () => {
    const effective_from = now?.effective_from ?? undefined;
    if (await write("formula_delete", { account_id: account.id, effective_from })) onClose();
  };

  return (
    <FormDialog
      title={`Formula for ${account.name}`}
      action="Save formula"
      onClose={onClose}
      onSave={save}
      extra={
        now && (
          <button type="button" className="btn bad" onClick={() => void remove()}>
            Remove
          </button>
        )
      }
    >
      <Field label="How it works" hint={info.hint}>
        <select value={mode} onChange={(e) => pickMode(e.target.value as Mode)}>
          {Object.entries(MODES).map(([key, m]) => (
            <option key={key} value={key}>
              {m.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Formula">
        <textarea
          data-focus
          className="mono"
          rows={2}
          spellCheck={false}
          value={formula}
          onChange={(e) => setFormula(e.target.value)}
        />
      </Field>
      <div className="row wrap hint">
        Start from{" "}
        {info.starts.map((s) => (
          <button key={s[0]} type="button" className="btn small" onClick={() => use(s)}>
            {s[0]}
          </button>
        ))}
      </div>
      <Numbers pairs={pairs} onChange={setPairs} />
      <p className="hint">
        You can also use{" "}
        {info.vars.map(([name, meaning], i) => (
          <span key={name}>
            {i > 0 && ", "}
            <code>{name}</code> ({meaning})
          </span>
        ))}
        , and the functions min, max, abs, round, floor, ceil, sqrt, exp, ln, if and tier.
      </p>
      {error && <p className="note bad">{error}</p>}
      {!error && points.length > 1 && (
        <div>
          <Growth points={points} today={iso()} />
          <p className="hint">
            {hasDeposits ? "Using your real deposits." : "Example with $10,000 deposited today."} Reaches{" "}
            {money(points.at(-1)!.value, account.currency)} by {month(points.at(-1)!.date)}.
          </p>
        </div>
      )}
      <Field
        label="Starts on"
        hint="Leave empty to use it from the first deposit. Set a date when the terms change, and earlier growth stays as it was."
      >
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

/** The named numbers a formula uses, such as its rate. */
function Numbers({ pairs, onChange }: { pairs: Pair[]; onChange: (pairs: Pair[]) => void }) {
  const set = (at: number, pair: Pair) => onChange(pairs.map((p, i) => (i === at ? pair : p)));
  return (
    <div className="field">
      <span>Your numbers</span>
      <div className="row wrap">
        {pairs.map(([name, value], i) => (
          <span className="row param" key={i}>
            <input aria-label="Name" className="mono" value={name} onChange={(e) => set(i, [e.target.value, value])} />=
            <input
              aria-label={`Value of ${name}`}
              inputMode="decimal"
              value={value}
              onChange={(e) => set(i, [name, e.target.value])}
            />
            <button
              type="button"
              className="btn quiet"
              aria-label={`Remove ${name}`}
              onClick={() => onChange(pairs.filter((_, at) => at !== i))}
            >
              ×
            </button>
          </span>
        ))}
        <button type="button" className="btn quiet" onClick={() => onChange([...pairs, ["", ""]])}>
          Add a number
        </button>
      </div>
    </div>
  );
}

/** The formula in use and the ones before it, newest first. */
export const Formulas = ({ list }: { list: Formula[] }) => (
  <table>
    <tbody>
      {[...list].reverse().map((f) => (
        <tr key={f.effective_from}>
          <td className="dim tight">From {f.effective_from ? day(f.effective_from) : "the first deposit"}</td>
          <td>
            <code>{f.formula}</code>
          </td>
          <td className="dim">
            {pairsOf(f.params)
              .map((p) => p.join(" = "))
              .join(", ")}
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);
