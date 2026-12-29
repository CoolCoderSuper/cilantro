// Bar and line charts, drawn as SVG.
import { type MouseEvent, useLayoutEffect, useRef, useState } from "react";
import { money } from "./api";

export interface Series {
  name: string;
  color: string;
  /** Null where there's nothing to draw. */
  values: (number | null)[];
}

interface ChartProps {
  kind: "line" | "bar";
  labels: string[];
  /** Give dates when they are unevenly spaced, so the line is drawn to scale. */
  dates?: string[];
  series: Series[];
  height?: number;
  mark?: { at: number; label: string };
  format?: (n: number) => string;
  /** No table button, for when the numbers are already beside it. */
  bare?: boolean;
  /** The first series sits at the bottom. */
  stacked?: boolean;
  picked?: number | null;
  onPick?: (i: number) => void;
}

export function Chart({ height = 220, format = (n) => money(n), ...props }: ChartProps) {
  const { kind, labels, series, bare, mark, picked, onPick } = props;
  const [ref, width] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const plot = plotFor(props, width, height);
  if (!plot) return null;

  const follow = (e: MouseEvent<SVGSVGElement>) => {
    const at = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const away = (i: number) => Math.abs(plot.x(i) - at);
    setHover(labels.reduce((best, _, i) => (away(i) < away(best) ? i : best), 0));
  };
  return (
    <div>
      {(!bare || series.length > 1) && (
        <div className="row" style={{ paddingBottom: 8 }}>
          {series.length > 1 && <Legend kind={kind} series={series} />}
          <span className="grow" />
          {!bare && (
            <button className="btn quiet" style={{ height: 26 }} onClick={() => setTable(!table)}>
              {table ? "Show chart" : "Show table"}
            </button>
          )}
        </div>
      )}
      <div className="chart" ref={ref}>
        {table && <ChartTable labels={labels} series={series} height={height + 60} format={format} />}
        {!table && (
          <svg
            height={height}
            role="img"
            aria-label={`${series.map((s) => s.name).join(" and ")} from ${labels[0]} to ${labels.at(-1)}`}
            onMouseLeave={() => setHover(null)}
            onMouseMove={follow}
          >
            <Axes kind={kind} labels={labels} plot={plot} height={height} />
            {mark && <Mark {...mark} plot={plot} />}
            {kind === "bar" && <Bars {...props} plot={plot} hover={hover} />}
            {kind === "line" && <Lines series={series} plot={plot} hover={hover} />}
            {onPick && (
              <PickAreas
                labels={labels}
                series={series}
                plot={plot}
                format={format}
                picked={picked}
                onPick={onPick}
                onHover={setHover}
              />
            )}
          </svg>
        )}
        {hover !== null && !table && (
          <Tip at={hover} x={plot.x(hover)} width={width} labels={labels} series={series} format={format} />
        )}
      </div>
    </div>
  );
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

// ---------- where things go ----------

/** The area inside the axes, and how to place a value (`y`) or a position along the bottom (`x`). */
interface Plot {
  left: number;
  top: number;
  width: number;
  height: number;
  /** The width each label gets. */
  slot: number;
  ticks: number[];
  x: (i: number) => number;
  y: (value: number) => number;
}

/** Null when there's nothing to draw. */
function plotFor(
  { kind, labels, dates, series, stacked }: ChartProps,
  outerWidth: number,
  outerHeight: number,
): Plot | null {
  const heights = stacked
    ? labels.map((_, i) => stackedUnder(series, i, series.length))
    : series.flatMap((s) => s.values);
  const values = heights.filter((v) => v !== null);
  if (!values.length) return null;
  const left = 46,
    top = 8,
    bottom = 24,
    right = 6;
  const width = Math.max(outerWidth - left - right, 10);
  const height = outerHeight - top - bottom;
  const slot = width / labels.length;
  const ticks = ticksFor(kind, Math.min(...values), Math.max(...values));
  const [low, high] = [ticks[0], ticks.at(-1)!];

  const times = dates?.map((d) => Date.parse(d));
  /** How far along the line a point is, from 0 to 1. */
  const along = (i: number) => {
    if (labels.length < 2) return 0.5;
    return times ? (times[i] - times[0]) / (times.at(-1)! - times[0]) : i / (labels.length - 1);
  };
  return {
    left,
    top,
    width,
    height,
    slot,
    ticks,
    x: (i) => left + (kind === "bar" ? slot * (i + 0.5) : along(i) * width),
    y: (value) => top + height - ((value - low) / (high - low)) * height,
  };
}

/** What the series below this one add up to. */
const stackedUnder = (series: Series[], i: number, below: number) =>
  series.slice(0, below).reduce((n, s) => n + Math.max(0, s.values[i] ?? 0), 0);

/** Bars start at zero. Lines may zoom in, but only when the values sit far from it. */
function ticksFor(kind: "line" | "bar", low: number, high: number) {
  const fromZero = kind === "bar" || low < (high - low) * 2;
  return scale(fromZero ? Math.min(0, low) : low, kind === "bar" ? Math.max(0, high) : high);
}

/** Round numbers that cover the range, about four steps apart. */
function scale(low: number, high: number) {
  if (low === high) {
    high += 1;
    low = Math.min(0, low);
  }
  const raw = (high - low) / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw)!;
  const ticks: number[] = [];
  for (let t = Math.floor(low / step) * step; t < high + step * 0.999; t += step) ticks.push(Math.round(t * 100) / 100);
  return ticks;
}

// ---------- axes ----------

function short(n: number) {
  const size = Math.abs(n),
    sign = n < 0 ? "\u2212" : "";
  if (size >= 1e6) return `${sign}${+(size / 1e6).toFixed(2)}M`;
  if (size >= 1e3) return `${sign}${+(size / 1e3).toFixed(1)}k`;
  return `${sign}${+size.toFixed(2)}`;
}

/** Which labels fit without touching, leaving out repeats. */
function labelsThatFit(labels: string[], x: Plot["x"]) {
  const shown: number[] = [];
  labels.forEach((label, i) => {
    const last = shown.at(-1);
    if (last === undefined || (x(i) - x(last) >= label.length * 7 + 12 && label !== labels[last])) shown.push(i);
  });
  return shown;
}

function Axes({ kind, labels, plot, height }: { kind: "line" | "bar"; labels: string[]; plot: Plot; height: number }) {
  const { left, width, ticks, x, y } = plot;
  // The ends of a line reach the edges, so their labels lean inward.
  const anchor = (i: number) => {
    if (kind === "bar") return "middle";
    if (i === 0) return "start";
    return i === labels.length - 1 ? "end" : "middle";
  };
  return (
    <>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={left} x2={left + width} y1={y(t)} y2={y(t)} stroke="var(--grid)" />
          <text x={left - 8} y={y(t) + 4} textAnchor="end">
            {short(t)}
          </text>
        </g>
      ))}
      {labelsThatFit(labels, x).map((i) => (
        <text key={i} x={x(i)} y={height - 5} textAnchor={anchor(i)}>
          {labels[i]}
        </text>
      ))}
    </>
  );
}

/** A line down the chart with a word beside it, such as Today. */
const Mark = ({ at, label, plot: { x, top, height } }: { at: number; label: string; plot: Plot }) => (
  <g>
    <line x1={x(at)} x2={x(at)} y1={top} y2={top + height} stroke="var(--line-strong)" />
    <text x={x(at) + 6} y={top + 11}>
      {label}
    </text>
  </g>
);

// ---------- bars ----------

const GAP = 2;
interface Shape {
  x: number;
  base: number;
  size: number;
  width: number;
  radius: number;
}

/** A bar with rounded corners at the end away from its base. */
function barPath({ x, base, size, width, radius: r }: Shape, up = true) {
  const across = `h${width - 2 * r}`;
  if (up) return `M${x},${base}V${base - size + r}q0,${-r} ${r},${-r}${across}q${r},0 ${r},${r}V${base}z`;
  return `M${x},${base}V${base + size - r}q0,${r} ${r},${r}${across}q${r},0 ${r},${-r}V${base}z`;
}
const rounding = (size: number, width: number) => Math.min(4, size, width / 2);

function Bars({ series, stacked, picked, plot, hover }: ChartProps & { plot: Plot; hover: number | null }) {
  const { left, top, slot, height, width, ticks, x, y } = plot;
  const zero = y(Math.max(0, ticks[0]));
  const thick = Math.max(1, Math.min(22, (slot * 0.7 - GAP) / (stacked ? 1 : series.length)));

  /** Side by side, up or down from zero. */
  const beside = (value: number, i: number, k: number) => {
    const all = series.length * thick + (series.length - 1) * GAP;
    const size = Math.abs(y(value) - zero);
    const shape = {
      x: x(i) - all / 2 + k * (thick + GAP),
      base: zero,
      size,
      width: thick,
      radius: rounding(size, thick),
    };
    return <path key={i} d={barPath(shape, value > 0)} fill={series[k].color} />;
  };
  /** On top of the ones before it, with a small gap. Only the top one is rounded. */
  const onTop = (value: number, i: number, k: number) => {
    if (value < 0) return null;
    const under = stackedUnder(series, i, k);
    const base = y(Math.max(ticks[0], under)) - (under ? GAP : 0);
    const size = Math.max(0, base - y(under + value));
    const covered = series.slice(k + 1).some((s) => (s.values[i] ?? 0) > 0);
    const shape = { x: x(i) - thick / 2, base, size, width: thick, radius: covered ? 0 : rounding(size, thick) };
    const faded = picked != null && picked !== i;
    return <path key={i} d={barPath(shape)} fill={series[k].color} opacity={faded ? 0.35 : undefined} />;
  };
  return (
    <>
      {hover !== null && (
        <rect x={left + slot * hover} y={top} width={slot} height={height} fill="var(--ink)" opacity=".05" />
      )}
      {series.map((s, k) => s.values.map((value, i) => (value ? (stacked ? onTop : beside)(value, i, k) : null)))}
      <line x1={left} x2={left + width} y1={zero} y2={zero} stroke="var(--line-strong)" />
    </>
  );
}

// ---------- lines ----------

/** Starts again after each gap. */
const linePath = (values: Series["values"], { x, y }: Plot) =>
  values
    .map((v, i) => {
      if (v === null) return "";
      const joins = i > 0 && values[i - 1] !== null;
      return `${joins ? "L" : "M"}${x(i)},${y(v)}`;
    })
    .join("");

function Lines({ series, plot, hover }: { series: Series[]; plot: Plot; hover: number | null }) {
  const { top, height, x, y } = plot;
  return (
    <>
      {series.map((s, k) => (
        <path
          key={k}
          fill="none"
          stroke={s.color}
          strokeWidth="2"
          strokeLinejoin="round"
          d={linePath(s.values, plot)}
        />
      ))}
      {hover !== null && (
        <g>
          <line x1={x(hover)} x2={x(hover)} y1={top} y2={top + height} stroke="var(--faint)" />
          {series.map((s) => {
            const value = s.values[hover];
            if (value === null) return null;
            return (
              <circle
                key={s.name}
                cx={x(hover)}
                cy={y(value)}
                r="4.5"
                fill={s.color}
                stroke="var(--panel)"
                strokeWidth="2"
              />
            );
          })}
        </g>
      )}
    </>
  );
}

// ---------- beside the drawing ----------

const Legend = ({ kind, series }: { kind: "line" | "bar"; series: Series[] }) => (
  <div className="legend">
    {series.map((s) => (
      <span key={s.name}>
        <i className={kind === "bar" ? "square" : ""} style={{ background: s.color }} />
        {s.name}
      </span>
    ))}
  </div>
);

interface PickAreasProps {
  labels: string[];
  series: Series[];
  plot: Plot;
  format: (n: number) => string;
  picked?: number | null;
  onPick: (i: number) => void;
  onHover: (i: number | null) => void;
}
/** An invisible button over each label's part of the chart. */
function PickAreas({ labels, series, plot, format, picked, onPick, onHover }: PickAreasProps) {
  const says = (i: number) => series.map((s) => `${s.name} ${format(s.values[i] ?? 0)}`).join(", ");
  return labels.map((label, i) => (
    <rect
      key={i}
      className="pickable"
      x={plot.left + plot.slot * i}
      y={plot.top}
      width={plot.slot}
      height={plot.height}
      fill="transparent"
      role="button"
      tabIndex={0}
      aria-pressed={picked === undefined ? undefined : picked === i}
      aria-label={`${label}, ${says(i)}`}
      onFocus={() => onHover(i)}
      onBlur={() => onHover(null)}
      onClick={() => onPick(i)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onPick(i);
      }}
    />
  ));
}

interface NumbersProps {
  labels: string[];
  series: Series[];
  format: (n: number) => string;
}
/** The numbers under the pointer, on whichever side has room. */
function Tip({ at, x, width, labels, series, format }: NumbersProps & { at: number; x: number; width: number }) {
  return (
    <div className="tip" style={x > width / 2 ? { right: width - x + 12 } : { left: x + 12 }}>
      <b>{labels[at]}</b>
      {series.map((s) => {
        const value = s.values[at];
        return (
          value !== null && (
            <div key={s.name}>
              <span className="dim">{s.name}</span>
              <span>{format(value)}</span>
            </div>
          )
        );
      })}
    </div>
  );
}

const ChartTable = ({ labels, series, height, format }: NumbersProps & { height: number }) => (
  <div style={{ maxHeight: height, overflow: "auto" }}>
    <table>
      <thead>
        <tr>
          <th />
          {series.map((s) => (
            <th key={s.name} className="num">
              {s.name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {labels.map((label, i) => (
          <tr key={i}>
            <td>{label}</td>
            {series.map((s) => {
              const value = s.values[i];
              return (
                <td key={s.name} className="num">
                  {value === null ? "" : format(value)}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
