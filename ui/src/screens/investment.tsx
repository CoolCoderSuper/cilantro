// An investment account: what it's worth, how it grew, and what's in it.
import { type ReactNode, useState } from "react";
import { type Account, day, iso, money, month, sentence, useRead } from "../api";
import { DepositDialog, StatementDialog } from "./investment/dialogs";
import { FormulaDialog, Formulas, Growth } from "./investment/formula";
import { MatchDialog } from "./investment/match";
import type { Investment } from "./investment/model";
import { Deposits, Holdings, Statements, Trades } from "./investment/tables";

type DialogName = "deposit" | "statement" | "formula" | "match";
interface PartProps {
  account: Account;
  data: Investment;
  open: (dialog: DialogName) => void;
}

export function InvestmentView({ account }: { account: Account }) {
  const [ahead, setAhead] = useState(24);
  const [dialog, setDialog] = useState<DialogName | null>(null);
  const { data, error } = useRead<Investment>("investment_get", { account_id: account.id, months_ahead: ahead });
  if (error && !data)
    return (
      <div className="body">
        <p className="note bad">{sentence(String(error))}</p>
      </div>
    );
  if (!data) return null;

  const formula = data.formulas.at(-1);
  // Filled in from a brokerage's files, rather than by hand.
  const broker = data.holdings !== null || data.trades.length > 0;
  const part: PartProps = { account, data, open: setDialog };
  const close = () => setDialog(null);
  return (
    <div className="body fill">
      <div className="row top">
        <Totals account={account} data={data} />
        {!broker && (
          <>
            <button className="btn go" onClick={() => setDialog("deposit")}>
              Add a deposit
            </button>
            <button className="btn" onClick={() => setDialog("statement")}>
              Enter a statement
            </button>
          </>
        )}
      </div>
      {data.holdings?.incomplete && (
        <p className="note">
          Your BMO transactions here don't add up to the cash BMO shows, so what you put in and your growth may be
          wrong. Import a transactions file that goes back to the account's first day.
        </p>
      )}
      {data.points.length > 1 && <Growth points={data.points} today={data.today} />}
      {data.points.length > 1 && formula && (
        <LookAhead account={account} data={data} months={ahead} onChange={setAhead} />
      )}
      {(!broker || formula) && <FormulaSection {...part} />}
      {broker ? <BrokerTabs {...part} /> : <ByHand {...part} />}
      {dialog === "deposit" && <DepositDialog account={account} onClose={close} />}
      {dialog === "match" && <MatchDialog account={account} deposited={data.deposited} onClose={close} />}
      {dialog === "statement" && <StatementDialog account={account} onClose={close} />}
      {dialog === "formula" && (
        <FormulaDialog account={account} now={formula} hasDeposits={data.deposits.length > 0} onClose={close} />
      )}
    </div>
  );
}

function Totals({ account, data: { value, deposited, growth } }: { account: Account; data: Investment }) {
  const own = (n: number) => money(n, account.currency);
  return (
    <div className="stats grow">
      <div>
        <span>Worth</span>
        <b>{own(value)}</b>
      </div>
      <div>
        <span>Put in</span>
        <b>{own(deposited)}</b>
      </div>
      <div>
        <span>Growth</span>
        <b className={growth > 0 ? "in" : undefined}>{own(growth)}</b>
      </div>
      {deposited > 0 && (
        <div>
          <span>Return so far</span>
          <b>{((growth / deposited) * 100).toFixed(1)}%</b>
        </div>
      )}
    </div>
  );
}

// ---------- growth ----------

const AHEAD: [number, string][] = [
  [0, "Not at all"],
  [12, "1 year"],
  [24, "2 years"],
  [60, "5 years"],
  [120, "10 years"],
  [240, "20 years"],
  [360, "30 years"],
];
interface LookAheadProps {
  account: Account;
  data: Investment;
  months: number;
  onChange: (months: number) => void;
}
function LookAhead({ account, data, months, onChange }: LookAheadProps) {
  const end = data.points.at(-1)!;
  return (
    <div className="row hint" style={{ paddingTop: 6 }}>
      <label className="check">
        Look ahead{" "}
        <select value={months} onChange={(e) => onChange(Number(e.target.value))}>
          {AHEAD.map(([n, label]) => (
            <option key={n} value={n}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {months > 0 && (
        <span>
          Reaches {money(end.value, account.currency)} by {month(end.date)} with no more deposits.
        </span>
      )}
    </div>
  );
}

function FormulaSection({ data, open }: PartProps) {
  const some = data.formulas.length > 0;
  return (
    <section className="section">
      <header>
        <h2>Formula</h2>
        <button className="btn" onClick={() => open("formula")}>
          {some ? "Change it" : "Add a formula"}
        </button>
      </header>
      {some ? (
        <Formulas list={data.formulas} />
      ) : (
        <p className="dim">
          Add the formula your investment uses and Cilantro applies it to every deposit. Without one, enter values from
          your statements.
        </p>
      )}
    </section>
  );
}

// ---------- what's in it ----------

const MatchButton = ({ open }: Pick<PartProps, "open">) => (
  <button className="btn" onClick={() => open("match")}>
    Match bank transactions
  </button>
);
const DepositList = ({ account, data }: Pick<PartProps, "account" | "data">) =>
  data.deposits.length ? <Deposits list={data.deposits} account={account} /> : <p className="dim">No deposits yet.</p>;

const ByHand = ({ account, data, open }: PartProps) => (
  <div className="cols wide-first">
    <section className="section">
      <header>
        <h2>Deposits and withdrawals</h2>
        <MatchButton open={open} />
      </header>
      <DepositList account={account} data={data} />
    </section>
    <section className="section">
      <header>
        <h2>Statements</h2>
      </header>
      <Statements list={data.statements} account={account} />
    </section>
  </div>
);

/** Each tab's label, what goes beside the tabs, and its table. */
interface Tab {
  label: string;
  beside?: ReactNode;
  table: ReactNode;
}

function BrokerTabs({ account, data, open }: PartProps) {
  const [at, setAt] = useState(0);
  const tabs: Tab[] = [
    {
      label: "Holdings",
      beside: data.holdings && <PricesFrom holdings={data.holdings} />,
      table: data.holdings ? (
        <Holdings list={data.holdings.rows} account={account} />
      ) : (
        <p className="dim">Import your holdings from BMO to see what you own.</p>
      ),
    },
    { label: "Activity", table: <Trades list={data.trades} /> },
    {
      label: "Deposits",
      beside: (
        <>
          <MatchButton open={open} />
          <button className="btn" onClick={() => open("deposit")}>
            Add a deposit
          </button>
        </>
      ),
      table: <DepositList account={account} data={data} />,
    },
    {
      label: "Past values",
      beside: (
        <button className="btn" onClick={() => open("statement")}>
          Enter a statement
        </button>
      ),
      table: <Statements list={data.statements} account={account} />,
    },
  ];
  return (
    <div className="cols single">
      <section className="section">
        <header className="tabs">
          {tabs.map(({ label }, i) => (
            <button key={label} aria-pressed={at === i} onClick={() => setAt(i)}>
              {label}
            </button>
          ))}
          <span className="grow" />
          {tabs[at].beside}
        </header>
        {tabs[at].table}
      </section>
    </div>
  );
}

function PricesFrom({ holdings: { quoted, date } }: { holdings: NonNullable<Investment["holdings"]> }) {
  if (!quoted) return <span className="dim">On {day(date)}</span>;
  const at = new Date(quoted),
    isToday = iso(at) === iso();
  const when = isToday ? at.toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" }) : day(iso(at));
  return (
    <span className="dim" title="From Yahoo Finance">
      Prices from {when}
    </span>
  );
}
