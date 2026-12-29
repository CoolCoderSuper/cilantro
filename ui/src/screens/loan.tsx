// A loan: when it is paid off, what it costs, and what paying more would save.
import { type ChangeEvent, useState } from "react";
import { type Account, day, iso, money, month, plural, sentence, useRead, write } from "../api";
import { Chart } from "../chart";
import { Field, FormDialog, num } from "../parts";
import { CADENCES } from "./bills";
import { Transactions } from "./transactions";

interface Row {
  date: string;
  payment: number;
  interest: number;
  principal: number;
  owed: number;
}
interface Payoff {
  payoff_date: string;
  payments: number;
  total_interest: number;
  schedule: Row[];
}
interface Loan {
  owed: number;
  rate_percent: number;
  payment: number;
  frequency: string;
  style: "amortizing" | "revolving";
  problem?: string;
  terms: { effective_from: string; rate_percent: number; payment: number }[];
  as_is?: Payoff;
  with_extra?: Payoff;
  difference?: { interest_saved: number; months_sooner: number } | null;
}

function LoanDialog({ account, loan, onClose }: { account: Account; loan?: Loan; onClose: () => void }) {
  const [style, setStyle] = useState<string>(loan?.style ?? "amortizing");
  const [rate, setRate] = useState(loan ? String(loan.rate_percent) : "");
  const [payment, setPayment] = useState(loan ? String(loan.payment) : "");
  const [frequency, setFrequency] = useState(loan?.frequency ?? "monthly");
  const [compounding, setCompounding] = useState("");
  const [first, setFirst] = useState(loan ? "" : iso());
  const [from, setFrom] = useState(loan ? iso() : account.opening_date);
  const save = () =>
    write("loan_save", {
      account_id: account.id,
      style,
      rate_percent: num(rate),
      payment: num(payment),
      frequency,
      compounding: compounding || undefined,
      first_payment: first || undefined,
      effective_from: from || undefined,
    });
  return (
    <FormDialog
      title={loan ? "Change the rate or payment" : "Set up this loan"}
      action="Save"
      onClose={onClose}
      onSave={save}
    >
      <div className="form">
        <Field label="Kind">
          <select autoFocus value={style} onChange={(e) => setStyle(e.target.value)}>
            <option value="amortizing">Mortgage or car loan</option>
            <option value="revolving">Line of credit</option>
          </select>
        </Field>
        <Field label="Yearly rate, percent">
          <input
            required
            inputMode="decimal"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
            placeholder="4.89"
          />
        </Field>
        <Field label="Regular payment">
          <input
            required
            inputMode="decimal"
            value={payment}
            onChange={(e) => setPayment(e.target.value)}
            placeholder="0.00"
          />
        </Field>
        <Field label="Payments">
          <select value={frequency} onChange={(e) => setFrequency(e.target.value)}>
            {CADENCES.slice(0, 4).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Interest compounds" hint="Canadian fixed-rate mortgages compound twice a year.">
          <select value={compounding} onChange={(e) => setCompounding(e.target.value)}>
            <option value="">{loan ? "Leave as it is" : "The usual for this kind"}</option>
            <option value="semiannual">Twice a year</option>
            <option value="monthly">Monthly</option>
            <option value="daily">Daily</option>
            <option value="annual">Yearly</option>
          </select>
        </Field>
        <Field
          label={loan ? "New payment date" : "A payment date"}
          hint={loan ? "Only if the payment day is changing." : "Any date a payment is due."}
        >
          <input type="date" required={!loan} value={first} onChange={(e) => setFirst(e.target.value)} />
        </Field>
        <Field label="Starts on" hint={loan && "Earlier payments keep the old terms."}>
          <input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
      </div>
    </FormDialog>
  );
}

function span(months: number) {
  const years = Math.floor(months / 12),
    rest = months % 12;
  const parts = [years > 0 && plural(years, "year"), rest > 0 && plural(rest, "month")];
  return parts.filter(Boolean).join(" and ") || "less than a month";
}

/** What you'd type to see what paying more does. */
interface More {
  extra: string;
  lump: string;
  on: string;
}

export function LoanView({ account }: { account: Account }) {
  const [more, setMore] = useState<More>({ extra: "", lump: "", on: iso() });
  const [full, setFull] = useState(false);
  const [dialog, setDialog] = useState(false);
  const { data, error } = useRead<Loan>(
    "loan_get",
    {
      account_id: account.id,
      extra_per_payment: num(more.extra) || 0,
      lump_sums: num(more.lump) && more.on ? [{ date: more.on, amount: num(more.lump) }] : [],
      full_schedule: full,
    },
    account.has_loan,
  );
  const open = () => setDialog(true);
  const form = dialog && <LoanDialog account={account} loan={data} onClose={() => setDialog(false)} />;

  if (!account.has_loan)
    return (
      <>
        <div className="empty">
          <h1>You owe {money(Math.abs(account.balance), account.currency)}</h1>
          <p>
            Add the rate and payment to see when it's paid off, how much interest is left, and what extra payments would
            save.
          </p>
          <button className="btn go" onClick={open}>
            Set up this loan
          </button>
        </div>
        {form}
      </>
    );
  const plan = (data?.with_extra ?? data?.as_is)?.schedule ?? [];
  return (
    <div className="body">
      {error && <p className="note bad">{sentence(String(error))}</p>}
      {data && (
        <>
          <div className="row top">
            <Totals loan={data} currency={account.currency} />
            <button className="btn" onClick={open}>
              Change rate or payment
            </button>
          </div>
          {data.problem && <p className="note bad">{sentence(data.problem)}</p>}
          <WhatIf more={more} onChange={setMore} saves={data.difference} />
          <Owing loan={data} />
          {plan.length > 0 && <Schedule rows={plan} full={full} onFull={setFull} />}
          {data.terms.length > 1 && <Terms list={data.terms} />}
        </>
      )}
      {account.transactions > 0 && (
        <section className="section">
          <header>
            <h2>Transactions</h2>
          </header>
          <div className="inset">
            <Transactions account={account.id} />
          </div>
        </section>
      )}
      {form}
    </div>
  );
}

function Totals({ loan, currency }: { loan: Loan; currency: string }) {
  const cadence = CADENCES.find(([key]) => key === loan.frequency)?.[1];
  return (
    <div className="stats grow">
      <div>
        <span>Owed</span>
        <b>{money(loan.owed, currency)}</b>
      </div>
      <div>
        <span>Rate</span>
        <b>{loan.rate_percent}%</b>
      </div>
      <div>
        <span>{cadence}</span>
        <b>{money(loan.payment)}</b>
      </div>
      {loan.as_is && (
        <>
          <div>
            <span>Paid off</span>
            <b>{month(loan.as_is.payoff_date)}</b>
          </div>
          <div>
            <span>Interest left</span>
            <b>{money(loan.as_is.total_interest, "CAD", false)}</b>
          </div>
        </>
      )}
    </div>
  );
}

function WhatIf({ more, onChange, saves }: { more: More; onChange: (m: More) => void; saves: Loan["difference"] }) {
  const set = (key: keyof More) => (e: ChangeEvent<HTMLInputElement>) => onChange({ ...more, [key]: e.target.value });
  return (
    <section className="section" style={{ paddingTop: 4 }}>
      <header>
        <h2>What if you paid more?</h2>
      </header>
      <div className="row wrap what-if">
        <label className="check">
          Extra on every payment{" "}
          <input inputMode="decimal" placeholder="0" value={more.extra} onChange={set("extra")} />
        </label>
        <label className="check">
          One payment of <input inputMode="decimal" placeholder="0" value={more.lump} onChange={set("lump")} />
        </label>
        <label className="check">
          on <input type="date" value={more.on} min={iso()} onChange={set("on")} />
        </label>
      </div>
      {saves && (
        <p className="answer">
          Saves <b className="in">{money(saves.interest_saved)}</b> in interest and finishes{" "}
          <b>{span(saves.months_sooner)}</b> sooner.
        </p>
      )}
    </section>
  );
}

// ---------- what you'll owe ----------

/** What is owed on each date. Plans can have different dates, so fill in between the ones they have. */
function along(rows: Row[], dates: string[]) {
  return dates.map((date) => {
    if (date > rows.at(-1)!.date) return null;
    const n = rows.findIndex((r) => r.date >= date);
    const after = rows[n],
      before = rows[n - 1];
    if (!before || after.date === date) return after.owed;
    const start = Date.parse(before.date);
    const part = (Date.parse(date) - start) / (Date.parse(after.date) - start);
    return Math.round((before.owed + (after.owed - before.owed) * part) * 100) / 100;
  });
}

function Owing({ loan }: { loan: Loan }) {
  // Both lines start from what is owed today.
  const now: Row = { date: iso(), payment: 0, interest: 0, principal: 0, owed: loan.owed };
  const plans = [
    { name: "As it is", color: "var(--s1)", rows: loan.as_is?.schedule ?? [] },
    { name: "Paying more", color: "var(--s2)", rows: loan.with_extra?.schedule ?? [] },
  ]
    .filter((p) => p.rows.length)
    .map((p) => ({ ...p, rows: [now, ...p.rows] }));
  const dates = [...new Set(plans.flatMap((p) => p.rows.map((r) => r.date)))].sort();
  if (dates.length < 2) return null;
  const series = plans.map(({ name, color, rows }) => ({ name, color, values: along(rows, dates) }));
  return (
    <section className="section">
      <header>
        <h2>What you'll owe</h2>
      </header>
      <Chart kind="line" dates={dates} labels={dates.map(month)} series={series} />
    </section>
  );
}

function Schedule({ rows, full, onFull }: { rows: Row[]; full: boolean; onFull: (full: boolean) => void }) {
  return (
    <section className="section">
      <header>
        <h2>Schedule</h2>
        <label className="check dim">
          <input type="checkbox" checked={full} onChange={(e) => onFull(e.target.checked)} />
          Every payment
        </label>
      </header>
      <div style={{ maxHeight: 380, overflow: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>{full ? "Date" : "Year"}</th>
              {["Paid", "Interest", "Principal", "Owed after"].map((h) => (
                <th key={h} className="num">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.date}>
                <td>{full ? day(r.date) : r.date.slice(0, 4)}</td>
                <td className="num">{money(r.payment)}</td>
                <td className="num">{money(r.interest)}</td>
                <td className="num">{money(r.principal)}</td>
                <td className="num">{money(r.owed)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const Terms = ({ list }: { list: Loan["terms"] }) => (
  <section className="section">
    <header>
      <h2>Rate history</h2>
    </header>
    <table>
      <tbody>
        {[...list].reverse().map((t) => (
          <tr key={t.effective_from}>
            <td>From {day(t.effective_from)}</td>
            <td className="num">{t.rate_percent}%</td>
            <td className="num">{money(t.payment)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </section>
);
