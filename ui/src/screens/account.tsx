import { type Account, money } from "../api";
import { InvestmentView } from "./investment";
import { LoanView } from "./loan";
import { Transactions } from "./transactions";

export function AccountPage({
  account: a,
  onEdit,
  onAdd,
  onImport,
}: {
  account: Account;
  onEdit: () => void;
  onAdd: () => void;
  onImport: () => void;
}) {
  const plain = a.kind !== "investment" && a.kind !== "loan";
  return (
    <>
      <header className="head">
        <h1>
          {a.name}
          {a.institution && <small>{a.institution}</small>}
        </h1>
        {plain && (
          <>
            <b className="balance">{money(a.balance, a.currency)}</b>
            <button className="btn" onClick={onImport}>
              Import<kbd>I</kbd>
            </button>
            <button className="btn" onClick={onAdd}>
              Add<kbd>A</kbd>
            </button>
          </>
        )}
        {a.kind === "investment" && !a.has_formula && (
          <button className="btn" onClick={onImport}>
            Import<kbd>I</kbd>
          </button>
        )}
        <button className="btn quiet" onClick={onEdit}>
          Edit account
        </button>
      </header>
      {a.kind === "investment" && <InvestmentView account={a} />}
      {a.kind === "loan" && <LoanView account={a} />}
      {plain && <Transactions account={a.id} />}
    </>
  );
}
