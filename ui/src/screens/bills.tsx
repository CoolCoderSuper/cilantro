import { useState } from "react";
import { type Bill, type Candidate, day, iso, money, useRead, write } from "../api";
import { type Column, type Filters, Grid, type Sort, sift } from "../grid";
import { AccountSelect, Field, FormDialog, num } from "../parts";

export const CADENCES: [string, string][] = [
  ["weekly", "Every week"],
  ["biweekly", "Every two weeks"],
  ["semimonthly", "Twice a month"],
  ["monthly", "Every month"],
  ["quarterly", "Every three months"],
  ["yearly", "Every year"],
];
const often = (c: string) => CADENCES.find(([k]) => k === c)?.[1] ?? c;

interface NewBill {
  merchant_id?: number;
  name: string;
  amount: number;
  last: string;
  account_id?: number;
  cadence?: string;
  next_due?: string;
}

/** The first monthly date after `from` that isn't already past. */
function nextMonth(from: string) {
  const d = new Date(`${from}T00:00`),
    today = iso();
  let out = from;
  for (let k = 1; out <= from || out < today; k++) {
    const end = new Date(d.getFullYear(), d.getMonth() + k + 1, 0).getDate();
    out = iso(new Date(d.getFullYear(), d.getMonth() + k, Math.min(d.getDate(), end)));
  }
  return out;
}

export function BillDialog({ bill, from, onClose }: { bill?: Bill; from?: NewBill; onClose: () => void }) {
  const start = bill?.amount ?? from?.amount ?? 0;
  const [name, setName] = useState(bill?.name ?? from?.name ?? "");
  const [kind, setKind] = useState<string>(bill?.kind ?? (start > 0 ? "income" : "bill"));
  const [amount, setAmount] = useState(start ? String(Math.abs(start)) : "");
  const [cadence, setCadence] = useState(bill?.cadence ?? from?.cadence ?? "monthly");
  const [due, setDue] = useState(bill?.next_due ?? from?.next_due ?? (from ? nextMonth(from.last) : iso()));
  const [account, setAccount] = useState<number | "">(bill?.account_id ?? from?.account_id ?? "");
  const [ended, setEnded] = useState(bill?.state === "ended");
  const save = () => {
    const n = Math.abs(num(amount) ?? 0);
    return write("bill_save", {
      id: bill?.id,
      name,
      kind,
      merchant_id: from?.merchant_id,
      account_id: account || undefined,
      amount: kind === "income" ? n : -n,
      cadence,
      next_due: due,
      ended: bill ? ended : undefined,
    });
  };
  return (
    <FormDialog
      title={bill ? "Edit bill" : "Add a bill"}
      action="Save"
      onClose={onClose}
      onSave={save}
      extra={
        bill && (
          <button
            type="button"
            className="btn bad"
            onClick={async () => {
              if (await write("bill_delete", { id: bill.id })) onClose();
            }}
          >
            Delete
          </button>
        )
      }
    >
      <div className="form">
        <Field label="Name">
          <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Kind">
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="bill">Bill</option>
            <option value="subscription">Subscription</option>
            <option value="income">Regular income</option>
          </select>
        </Field>
        <Field label="Usual amount">
          <input required inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="How often">
          <select value={cadence} onChange={(e) => setCadence(e.target.value)}>
            {CADENCES.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Next due">
          <input type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
        <Field label="Account">
          <AccountSelect value={account} onChange={setAccount} blank="Any account" />
        </Field>
        {bill && (
          <label className="check wide">
            <input type="checkbox" checked={ended} onChange={(e) => setEnded(e.target.checked)} />
            This has ended
          </label>
        )}
      </div>
    </FormDialog>
  );
}

function State({ b }: { b: Bill }) {
  if (b.state === "ended") return <span className="tag">Ended</span>;
  if (b.state === "late")
    return <span className="tag bad">{b.days_until === -1 ? "1 day late" : `${-b.days_until} days late`}</span>;
  const when =
    b.days_until === -1
      ? "Yesterday"
      : b.days_until < 0
        ? `${-b.days_until} days ago`
        : b.days_until === 0
          ? "Today"
          : b.days_until === 1
            ? "Tomorrow"
            : `In ${b.days_until} days`;
  return b.state === "due_soon" ? <span className="tag warn">{when}</span> : <span className="dim">{when}</span>;
}

const STATES: [Bill["state"], string][] = [
  ["late", "Late"],
  ["due_soon", "Due soon"],
  ["upcoming", "Upcoming"],
  ["ended", "Ended"],
];

function BillTable({ bills, ended, onEdit }: { bills: Bill[]; ended: boolean; onEdit: (b: Bill) => void }) {
  const [filters, setFilters] = useState<Filters>({});
  const [sort, setSort] = useState<Sort | null>(null);
  // Status and how often are filtered by their place in the list, so they also sort in that order.
  const columns: Column<Bill>[] = [
    {
      key: "name",
      label: "Name",
      kind: "text",
      width: "minmax(90px, 1fr)",
      value: (b) => b.name,
      cell: (b) => (
        <button className="cat cut strong" title={b.name} onClick={() => onEdit(b)}>
          {b.name}
        </button>
      ),
    },
    {
      key: "due",
      label: "Due",
      kind: "date",
      width: "minmax(84px, 116px)",
      value: (b) => b.next_due,
      cell: (b) => day(b.next_due),
    },
    {
      key: "status",
      label: "Status",
      kind: "choice",
      width: "minmax(92px, 130px)",
      value: (b) => STATES.findIndex(([k]) => k === b.state),
      cell: (b) => <State b={b} />,
      choices: STATES.map(([k, label], id) => ({ id, label, k })).filter((x) => ended || x.k !== "ended"),
    },
    {
      key: "often",
      label: "How often",
      kind: "choice",
      width: "minmax(60px, 170px)",
      value: (b) => CADENCES.findIndex(([k]) => k === b.cadence),
      cell: (b) => (
        <span className="dim" title={often(b.cadence)}>
          {often(b.cadence)}
        </span>
      ),
      choices: CADENCES.map(([, label], id) => ({ id, label })),
    },
    {
      key: "paid",
      label: "Last paid",
      kind: "date",
      width: "minmax(84px, 116px)",
      value: (b) => b.last_paid ?? "",
      cell: (b) => <span className="dim">{b.last_paid ? day(b.last_paid) : "Not yet"}</span>,
    },
    {
      key: "amount",
      label: "Amount",
      kind: "number",
      width: "minmax(92px, 190px)",
      value: (b) => b.amount,
      cell: (b) => {
        const last = b.amount_changed && b.last_amount !== null ? `last was ${money(b.last_amount)}` : undefined;
        return (
          <>
            {last && <span className="hint late was">{last}</span>}
            <span title={last}>{money(b.amount)}</span>
          </>
        );
      },
    },
  ];
  // As tall as its rows, so the page is the only thing that scrolls.
  return (
    <Grid
      columns={columns}
      rows={sift(bills, columns, filters, sort)}
      id={(b) => b.id}
      filters={filters}
      setFilters={setFilters}
      sort={sort}
      setSort={setSort}
      height={Infinity}
      onDoubleClick={onEdit}
      empty="Nothing matches."
    />
  );
}

export function Bills() {
  const [ended, setEnded] = useState(false);
  const data = useRead<{ bills: Bill[]; monthly_total: { bills?: number; income?: number } }>("bill_list", {
    include_ended: ended,
  }).data;
  const found = useRead<{ candidates: Candidate[] }>("bill_candidates").data?.candidates ?? [];
  const [edit, setEdit] = useState<null | { bill?: Bill; from?: NewBill }>(null);
  if (!data) return null;
  const add = ({ name, kind, merchant_id, account_id, amount, cadence, next_due }: Candidate) =>
    void write("bill_save", { name, kind, merchant_id, account_id, amount, cadence, next_due });
  return (
    <>
      <header className="head">
        <h1>Bills</h1>
        <label className="check dim">
          <input type="checkbox" checked={ended} onChange={(e) => setEnded(e.target.checked)} />
          Show ended
        </label>
        <button className="btn" onClick={() => setEdit({})}>
          Add a bill
        </button>
      </header>
      <div className="body">
        {data.bills.length > 0 && (
          <div className="stats">
            <div>
              <span>Bills in an average month</span>
              <b>{money(Math.abs(data.monthly_total.bills ?? 0))}</b>
            </div>
            <div>
              <span>Regular income in an average month</span>
              <b>{money(data.monthly_total.income ?? 0)}</b>
            </div>
          </div>
        )}
        {found.length > 0 && (
          <section className="section" style={{ paddingTop: 0 }}>
            <header>
              <h2>These repeat. Are they bills?</h2>
            </header>
            <table>
              <tbody>
                {found.map((c) => (
                  <tr key={`${c.merchant_id}${c.kind}`}>
                    <td>
                      <b className="strong">{c.name}</b>
                      <div className="hint">
                        {often(c.cadence)}, seen {c.times_seen} times, last {day(c.last_date)}
                      </div>
                    </td>
                    <td className="num">
                      {c.amount_varies && <span className="dim">about </span>}
                      {money(c.amount)}
                    </td>
                    <td style={{ width: 1 }}>
                      <span className="row">
                        <button className="btn" onClick={() => add(c)}>
                          {c.kind === "income" ? "Regular income" : "It's a bill"}
                        </button>
                        <button
                          className="btn quiet"
                          onClick={() => void write("not_a_bill", { merchant_id: c.merchant_id })}
                        >
                          Never
                        </button>
                        <button className="btn quiet" onClick={() => setEdit({ from: { ...c, last: c.last_date } })}>
                          Edit first
                        </button>
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
        {data.bills.length > 0 && (
          <section className="section">
            <BillTable bills={data.bills} ended={ended} onEdit={(bill) => setEdit({ bill })} />
          </section>
        )}
        {!data.bills.length && !found.length && (
          <div className="empty">
            <h1>No bills yet</h1>
            <p>
              After you import a couple of months, Cilantro looks for payments that repeat and asks about each one once.
            </p>
          </div>
        )}
      </div>
      {edit && <BillDialog {...edit} onClose={() => setEdit(null)} />}
    </>
  );
}
