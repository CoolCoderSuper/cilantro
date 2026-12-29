// Entering a deposit or a statement by hand.
import { useState } from "react";
import { type Account, iso, write } from "../../api";
import { AccountSelect, Field, FormDialog, num } from "../../parts";

interface DialogProps {
  account: Account;
  onClose: () => void;
}

export function DepositDialog({ account, onClose }: DialogProps) {
  const [out, setOut] = useState(false);
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(iso());
  const [from, setFrom] = useState<number | "">("");
  const save = () => {
    const size = Math.abs(num(amount) ?? 0);
    return write("deposit_add", {
      account_id: account.id,
      date,
      amount: out ? -size : size,
      from_account_id: from || undefined,
    });
  };
  return (
    <FormDialog
      title={out ? "Withdraw money" : "Add a deposit"}
      action={out ? "Add withdrawal" : "Add deposit"}
      onClose={onClose}
      onSave={save}
    >
      <div className="form">
        <Field label="Amount">
          <input
            autoFocus
            required
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            placeholder="0.00"
          />
        </Field>
        <Field label="Direction">
          <select value={out ? "out" : "in"} onChange={(e) => setOut(e.target.value === "out")}>
            <option value="in">Deposit</option>
            <option value="out">Withdrawal</option>
          </select>
        </Field>
        <Field label="Date">
          <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label={out ? "Sent to" : "Came from"} hint="Leave this as it is if the bank side is already imported.">
          <AccountSelect
            value={from}
            onChange={setFrom}
            blank="Don't add the other side"
            only={(a) => a.id !== account.id}
          />
        </Field>
      </div>
    </FormDialog>
  );
}

export function StatementDialog({ account, onClose }: DialogProps) {
  const [value, setValue] = useState("");
  const [date, setDate] = useState(iso());
  const save = () => write("valuation_set", { account_id: account.id, date, value: num(value) });
  return (
    <FormDialog title="Enter a statement value" action="Save" onClose={onClose} onSave={save}>
      <div className="form">
        <Field label="Worth">
          <input
            autoFocus
            required
            inputMode="decimal"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="0.00"
          />
        </Field>
        <Field label="On">
          <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </div>
      <p className="hint">
        {account.has_formula
          ? "Cilantro shows how far your formula is from the statement."
          : "Without a formula, the latest statement plus later deposits is the account's value."}
      </p>
    </FormDialog>
  );
}
