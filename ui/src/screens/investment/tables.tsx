// The tables on an investment's page.
import { useState } from "react";
import { type Account, day, money, write } from "../../api";
import { type Column, type Filters, Grid, type Id, type Sort, sift } from "../../grid";
import { Amount } from "../../parts";
import type { Deposit, Holding, Statement, Trade } from "./model";

interface ListProps<R> {
  columns: Column<R>[];
  rows: R[];
  id: (r: R) => Id;
  by: string;
  empty?: string;
}
/** A short table that keeps its own filters and starts with the largest or newest first. */
function List<R>({ columns, rows, id, by, empty = "Nothing matches." }: ListProps<R>) {
  const [filters, setFilters] = useState<Filters>({});
  const [sort, setSort] = useState<Sort>({ by, down: true });
  return (
    <Grid
      columns={columns}
      rows={sift(rows, columns, filters, sort)}
      id={id}
      filters={filters}
      setFilters={setFilters}
      sort={sort}
      setSort={setSort}
      height="fit"
      empty={empty}
    />
  );
}

const shares = (n: number) => n.toLocaleString("en-CA", { maximumFractionDigits: 4 });
const percent = (n: number) => `${n.toFixed(1).replace("-", "\u2212")}%`;

// ---------- deposits ----------

/** What went in and came out. */
export function Deposits({ list, account }: { list: Deposit[]; account: Account }) {
  const said = (d: Deposit) => d.payee ?? d.note ?? (d.deposit_id ? "Typed in, not matched" : "Opening balance");
  const unmatch = (d: Deposit) =>
    write("deposit_unmatch", { account_id: account.id, transaction_id: d.transaction_id });
  const remove = (d: Deposit) => write("transaction_delete", { transaction_ids: [d.deposit_id] });
  const action = (d: Deposit) => {
    if (d.transaction_id)
      return (
        <button className="btn quiet small" onClick={() => void unmatch(d)}>
          Unmatch
        </button>
      );
    return (
      d.deposit_id && (
        <button className="btn quiet small" onClick={() => void remove(d)}>
          Remove
        </button>
      )
    );
  };
  const columns: Column<Deposit>[] = [
    {
      key: "date",
      label: "Date",
      kind: "date",
      width: "96px",
      value: (d) => d.date,
      cell: (d) => <span className="dim">{day(d.date)}</span>,
    },
    {
      key: "payee",
      label: "Payee",
      kind: "text",
      width: "minmax(0, 1fr)",
      value: said,
      cell: (d) => (
        <span className={d.payee ? undefined : "dim"} title={d.account ?? undefined}>
          {said(d)}
        </span>
      ),
    },
    {
      key: "amount",
      label: "Amount",
      kind: "number",
      width: "112px",
      value: (d) => d.amount,
      cell: (d) => <Amount n={d.amount} currency={account.currency} />,
    },
    { key: "act", label: null, width: "76px", cell: action },
  ];
  return <List columns={columns} rows={list} id={(d) => d.transaction_id ?? d.deposit_id ?? 0} by="date" />;
}

// ---------- holdings ----------

/** Green above zero and red below. */
const Change = ({ n, show }: { n: number; show: (n: number) => string }) => (
  <span className={n ? (n > 0 ? "in" : "late") : undefined}>{show(n)}</span>
);

function HoldingName({ h }: { h: Holding }) {
  return (
    <span title={h.name}>
      <b className="strong">{h.cash ? `${h.symbol} cash` : h.symbol}</b>
      {!h.cash && <span className="dim"> {h.name}</span>}
    </span>
  );
}

function HoldingPrice({ h }: { h: Holding }) {
  const price = money(h.price, h.currency);
  if (!h.price_from) return price;
  const why = `Yahoo doesn't have this one, so this is BMO's price from ${day(h.price_from)}`;
  return (
    <span className="dim" title={why}>
      {price}
    </span>
  );
}

export function Holdings({ list, account }: { list: Holding[]; account: Account }) {
  const own = (n: number) => money(n, account.currency);
  const columns: Column<Holding>[] = [
    {
      key: "name",
      label: "Holding",
      kind: "text",
      width: "minmax(108px, 1fr)",
      value: (h) => (h.cash ? `Cash ${h.symbol}` : `${h.symbol} ${h.name}`),
      cell: (h) => <HoldingName h={h} />,
    },
    {
      key: "shares",
      label: "Shares",
      kind: "number",
      width: "minmax(60px, 96px)",
      show: shares,
      value: (h) => (h.cash ? 0 : h.quantity),
      cell: (h) => !h.cash && shares(h.quantity),
    },
    {
      key: "price",
      label: "Price",
      kind: "number",
      width: "minmax(88px, 116px)",
      show: (n) => money(n),
      value: (h) => (h.cash ? 0 : h.price),
      cell: (h) => !h.cash && <HoldingPrice h={h} />,
    },
    {
      key: "value",
      label: "Value",
      kind: "number",
      width: "minmax(88px, 116px)",
      show: own,
      value: (h) => h.value,
      cell: (h) => own(h.value),
    },
    {
      key: "gain",
      label: "Gain",
      kind: "number",
      width: "minmax(80px, 116px)",
      show: own,
      value: (h) => h.gain ?? 0,
      cell: (h) => h.gain !== null && <Change n={h.gain} show={own} />,
    },
    {
      key: "percent",
      label: "Return",
      kind: "number",
      width: "minmax(66px, 88px)",
      show: percent,
      value: (h) => h.gain_percent ?? 0,
      cell: (h) => h.gain_percent !== null && <Change n={h.gain_percent} show={percent} />,
    },
  ];
  return <List columns={columns} rows={list} id={(h) => h.id} by="value" />;
}

// ---------- trades ----------

const TradeName = ({ t }: { t: Trade }) => (
  <span title={t.name}>
    {t.symbol && <b className="strong">{t.symbol} </b>}
    <span className="dim">{t.name}</span>
  </span>
);

export function Trades({ list }: { list: Trade[] }) {
  const kinds = [...new Set(list.map((t) => t.kind))].sort().map((kind) => ({ id: kind, label: kind }));
  const columns: Column<Trade>[] = [
    {
      key: "date",
      label: "Date",
      kind: "date",
      width: "104px",
      value: (t) => t.date,
      cell: (t) => <span className="dim">{day(t.date)}</span>,
    },
    {
      key: "kind",
      label: "Type",
      kind: "choice",
      width: "minmax(68px, 150px)",
      choices: kinds,
      value: (t) => t.kind,
      cell: (t) => t.kind,
    },
    {
      key: "name",
      label: "For",
      kind: "text",
      width: "minmax(88px, 1fr)",
      value: (t) => `${t.symbol ?? ""} ${t.name}`,
      cell: (t) => <TradeName t={t} />,
    },
    {
      key: "shares",
      label: "Shares",
      kind: "number",
      width: "minmax(60px, 96px)",
      show: shares,
      value: (t) => t.quantity,
      cell: (t) => t.quantity !== 0 && shares(t.quantity),
    },
    {
      key: "price",
      label: "Price",
      kind: "number",
      width: "minmax(80px, 116px)",
      show: (n) => money(n),
      value: (t) => t.price,
      cell: (t) => t.price !== 0 && money(t.price, t.currency),
    },
    {
      key: "amount",
      label: "Amount",
      kind: "number",
      width: "minmax(96px, 128px)",
      value: (t) => t.amount,
      cell: (t) => <Amount n={t.amount} currency={t.currency} />,
    },
  ];
  const empty = list.length ? undefined : "Import your transactions from BMO to see buys, sells and dividends here.";
  return <List columns={columns} rows={list} id={(t) => t.id} by="date" empty={empty} />;
}

// ---------- statements ----------

/** Values you entered from statements, newest first, and how far the formula is from each. */
export function Statements({ list, account }: { list: Statement[]; account: Account }) {
  const own = (n: number) => money(n, account.currency);
  const remove = (s: Statement) => write("valuation_set", { account_id: account.id, date: s.date });
  const drift = (n: number) => {
    if (Math.abs(n) < 0.01) return "Matches the formula";
    return `${own(Math.abs(n))} ${n > 0 ? "above" : "below"} the formula`;
  };
  return (
    <>
      {!list.length && <p className="dim">No statement values yet.</p>}
      <table>
        <tbody>
          {[...list].reverse().map((s) => (
            <tr key={s.id}>
              <td className="dim">{day(s.date)}</td>
              <td className="num">{own(s.value)}</td>
              <td className="num dim">{s.drift !== undefined && drift(s.drift)}</td>
              <td className="num tight">
                <button className="btn quiet" onClick={() => void remove(s)}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
