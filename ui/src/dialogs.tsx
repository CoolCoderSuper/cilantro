// Adding and editing an account or a transaction.
import { useState } from "react";
import { type Account, type Kind, type Tx, iso, money, write } from "./api";
import { AccountSelect, CategorySelect, Field, FormDialog, num } from "./parts";

const KINDS: [Kind, string][] = [
  ["chequing", "Chequing"],
  ["savings", "Savings"],
  ["credit", "Credit card"],
  ["investment", "Investment"],
  ["loan", "Loan, mortgage or line of credit"],
  ["cash", "Cash"],
  ["asset", "Property or other asset"],
];

export function AccountDialog({
  account,
  onClose,
  onSaved,
  onDeleted,
}: {
  account?: Account;
  onClose: () => void;
  onSaved: (id: number) => void;
  onDeleted: () => void;
}) {
  const [kind, setKind] = useState<Kind>(account?.kind ?? "chequing");
  const owes = kind === "credit" || kind === "loan";
  const [name, setName] = useState(account?.name ?? "");
  const [institution, setInstitution] = useState(account?.institution ?? "");
  const [currency, setCurrency] = useState(account?.currency ?? "CAD");
  const [balance, setBalance] = useState(
    account ? String(owes ? 0 - account.opening_balance : account.opening_balance) : "",
  );
  const [date, setDate] = useState(account?.opening_date ?? iso());
  const [closed, setClosed] = useState(account?.closed ?? false);
  const save = async () => {
    const amount = num(balance) ?? 0;
    const r = await write<{ id: number }>("account_save", {
      id: account?.id,
      name,
      kind,
      currency,
      institution: institution || undefined,
      opening_balance: owes ? -amount : amount,
      opening_date: date,
      closed: account ? closed : undefined,
    });
    if (r) onSaved(r.id);
    return r;
  };
  const remove = async () => {
    if (await write("account_delete", { id: account!.id })) {
      onClose();
      onDeleted();
    }
  };
  return (
    <FormDialog
      title={account ? "Edit account" : "Add an account"}
      action={account ? "Save" : "Add account"}
      onClose={onClose}
      onSave={save}
      extra={
        account && (
          <button type="button" className="btn bad" onClick={remove}>
            Delete
          </button>
        )
      }
    >
      <div className="form">
        <Field label="Name">
          <input autoFocus required value={name} onChange={(e) => setName(e.target.value)} placeholder="BMO Chequing" />
        </Field>
        <Field label="Kind">
          <select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {KINDS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Institution">
          <input value={institution} onChange={(e) => setInstitution(e.target.value)} placeholder="Optional" />
        </Field>
        <Field label="Currency">
          <input required maxLength={3} value={currency} onChange={(e) => setCurrency(e.target.value.toUpperCase())} />
        </Field>
        <Field
          label={owes ? "Amount owed on the start date" : "Balance on the start date"}
          hint={owes ? "Enter it as a positive number." : "Before any transactions you import."}
        >
          <input inputMode="decimal" value={balance} onChange={(e) => setBalance(e.target.value)} placeholder="0.00" />
        </Field>
        <Field label="Start date">
          <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {account && (
          <label className="check wide">
            <input type="checkbox" checked={closed} onChange={(e) => setClosed(e.target.checked)} />
            This account is closed
          </label>
        )}
      </div>
    </FormDialog>
  );
}

export function TransactionDialog({ account, tx, onClose }: { account?: number; tx?: Tx; onClose: () => void }) {
  const [acct, setAcct] = useState<number | "">(tx?.account_id ?? account ?? "");
  const [out, setOut] = useState(tx ? tx.amount < 0 : true);
  const [amount, setAmount] = useState(tx ? String(Math.abs(tx.amount)) : "");
  const [payee, setPayee] = useState(tx?.payee ?? "");
  const [date, setDate] = useState(tx?.date ?? iso());
  // Splits and transfers have their own dialogs, so only a plain transaction shows its category here.
  const plain = !tx || (tx.splits.length < 2 && !tx.transfer_id && !tx.splits[0]?.to_account_id);
  const filed = tx?.splits[0]?.category_id ?? "";
  const [category, setCategory] = useState<number | "">(filed);
  const [memo, setMemo] = useState(tx?.memo ?? "");
  const [all, setAll] = useState(false);
  const save = () => {
    const size = Math.abs(num(amount) ?? 0),
      signed = out ? -size : size;
    return tx
      ? write("transaction_update", {
          id: tx.id,
          date,
          payee,
          memo,
          amount: signed === tx.amount ? undefined : signed,
          category_id: category && category !== filed ? category : undefined,
          rename_merchant: all,
        })
      : write("transaction_add", {
          account_id: acct,
          date,
          amount: signed,
          payee,
          category_id: category || undefined,
          memo: memo || undefined,
        });
  };
  return (
    <FormDialog
      title={tx ? "Edit transaction" : "Add a transaction"}
      action={tx ? "Save" : "Add"}
      onClose={onClose}
      onSave={save}
      extra={
        tx && (
          <button
            type="button"
            className="btn bad"
            onClick={async () => {
              if (await write("transaction_delete", { transaction_ids: [tx.id] })) onClose();
            }}
          >
            Delete
          </button>
        )
      }
    >
      <div className="form">
        <Field wide label="Payee" hint={tx && tx.description !== tx.payee && `Bank text: ${tx.description}`}>
          <input autoFocus required value={payee} onChange={(e) => setPayee(e.target.value)} />
        </Field>
        {tx?.merchant_id && payee !== tx.payee && (
          <label className="check wide">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            Use this name for every transaction from this merchant
          </label>
        )}
        <Field label="Amount">
          <span className="row">
            <select
              aria-label="Direction"
              style={{ width: 116, flex: "none" }}
              value={out ? "out" : "in"}
              onChange={(e) => setOut(e.target.value === "out")}
            >
              <option value="out">Money out</option>
              <option value="in">Money in</option>
            </select>
            <input
              aria-label="Amount"
              className="grow"
              inputMode="decimal"
              required
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
            />
          </span>
        </Field>
        <Field label="Date">
          <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {!tx && (
          <Field label="Account">
            <AccountSelect value={acct} onChange={setAcct} />
          </Field>
        )}
        {plain && (
          <Field label="Category">
            <CategorySelect
              value={category}
              onChange={setCategory}
              blank={!tx ? "Work it out for me" : filed ? undefined : "No category yet"}
            />
          </Field>
        )}
        <Field wide={!tx || !plain} label="Note">
          <input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder="Optional" />
        </Field>
      </div>
    </FormDialog>
  );
}

interface Part {
  amount: string;
  category: number | "";
  to: number | "";
}
const cents = (n: number) => Math.round(n * 100) / 100;

export function SplitDialog({ tx, onClose }: { tx: Tx; onClose: () => void }) {
  const sign = tx.amount < 0 ? -1 : 1,
    total = Math.abs(tx.amount);
  const [parts, setParts] = useState<Part[]>(() => {
    const now = tx.splits.map((s): Part => ({
      amount: String(s.amount * sign),
      category: s.category_id ?? "",
      to: s.to_account_id ?? "",
    }));
    return now.length > 1 ? now : [...now, { amount: "", category: "", to: "" }];
  });
  const set = (i: number, change: Partial<Part>) => setParts(parts.map((p, k) => (k === i ? { ...p, ...change } : p)));
  const left = cents(total - parts.reduce((n, p) => n + (num(p.amount) || 0), 0));
  const save = () =>
    write("transaction_split", {
      transaction_id: tx.id,
      parts: parts
        .filter((p) => num(p.amount))
        .map((p) => ({
          amount: cents(num(p.amount)! * sign),
          category_id: p.category || undefined,
          to_account_id: p.to || undefined,
        })),
    });
  return (
    <FormDialog title={`Split ${money(total)} at ${tx.payee}`} action="Save split" onClose={onClose} onSave={save}>
      {parts.map((p, i) => (
        <div className="split" key={i}>
          <input
            aria-label="Amount"
            inputMode="decimal"
            data-focus={i === parts.length - 1 || undefined}
            value={p.amount}
            onChange={(e) => set(i, { amount: e.target.value })}
            placeholder="0.00"
          />
          <CategorySelect
            value={p.category}
            onChange={(category) => set(i, { category, to: "" })}
            blank="No category"
          />
          <AccountSelect
            value={p.to}
            onChange={(to) => set(i, { to, category: "" })}
            blank="or an account"
            only={(a) => a.id !== tx.account_id}
          />
          <button
            type="button"
            className="btn quiet"
            onClick={() => setParts(parts.filter((_, k) => k !== i))}
            disabled={parts.length < 2}
          >
            Remove
          </button>
        </div>
      ))}
      <div className="row">
        <button
          type="button"
          className="btn"
          onClick={() => setParts([...parts, { amount: left > 0 ? String(left) : "", category: "", to: "" }])}
        >
          Add a part
        </button>
        <span className={left ? "late" : "dim"}>
          {left ? `${money(Math.abs(left))} ${left > 0 ? "left to assign" : "too much"}` : "Adds up"}
        </span>
        {left > 0 && (
          <button
            type="button"
            className="btn quiet"
            onClick={() => set(parts.length - 1, { amount: String(cents((num(parts.at(-1)!.amount) || 0) + left)) })}
          >
            Put it in the last part
          </button>
        )}
      </div>
    </FormDialog>
  );
}
