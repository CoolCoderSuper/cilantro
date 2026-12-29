// Bringing in files from a bank or a brokerage.
import { useEffect, useRef, useState } from "react";
import { day, money, notify, plural, run, sentence, useAccounts, write } from "./api";
import { AccountSelect, Amount, Dialog, Field } from "./parts";

interface Mapping {
  date: number;
  description: number[];
  amount: number | null;
  debit: number | null;
  credit: number | null;
  date_format: string;
  flip_sign: boolean;
}
interface Preview {
  rows: number;
  new: number;
  already_there: number;
  from: string;
  to: string;
  money_in: number;
  money_out: number;
  warnings: string[];
  skipped: unknown[];
  mapping: Mapping | null;
  header: string[] | null;
  sample: { date: string; amount: number; description: string; already_there: boolean }[];
}
const FORMATS = [
  ["%Y-%m-%d", "2026-12-31"],
  ["%m/%d/%Y", "12/31/2026"],
  ["%d/%m/%Y", "31/12/2026"],
  ["%Y%m%d", "20261231"],
  ["%Y/%m/%d", "2026/12/31"],
  ["%b %d, %Y", "Dec 31, 2026"],
  ["%d %b %Y", "31 Dec 2026"],
  ["%m/%d/%y", "12/31/26"],
  ["%d/%m/%y", "31/12/26"],
];

/** What import_identify says about a file. */
interface Identified {
  path: string;
  kind: "holdings" | "activity" | "bank";
  account_id: number | null;
}
const nameOf = (path: string) => path.split(/[\\/]/).pop();

/** Loads something again whenever `keys` change, ignoring an answer that comes back too late. */
function useLatest<T>(load: () => Promise<T> | null, use: (value: T) => void, keys: unknown[]) {
  useEffect(() => {
    let live = true;
    void load()?.then((value) => {
      if (live) use(value);
    });
    return () => {
      live = false;
    };
  }, keys);
}

/** A file that can't be read goes to the bank dialog, which says why. */
const identify = (path: string): Promise<Identified> =>
  run<Omit<Identified, "path">>("import_identify", { path }).then(
    (r) => ({ path, ...r }),
    () => ({ path, kind: "bank", account_id: null }),
  );

interface ImportDialogProps {
  paths?: string[];
  account?: number;
  onClose: () => void;
  onDone: (account?: number) => void;
  onNewAccount: () => void;
}
/** Sorts out what was picked or dropped. Brokerage files go in together, and bank files one at a time. */
export function ImportDialog({ paths: first = [], account, onClose, onDone, onNewAccount }: ImportDialogProps) {
  const accounts = useAccounts().filter((a) => !a.closed);
  const [paths, setPaths] = useState(first);
  const [files, setFiles] = useState<Identified[] | null>(null);
  const ask = async () => {
    const picked = await window.cilantro.pickFiles();
    if (picked.length) setPaths(picked);
  };
  const asked = useRef(false);
  useEffect(() => {
    if (first.length || !accounts.length || asked.current) return;
    asked.current = true;
    void ask();
  });
  useLatest(() => Promise.all(paths.map(identify)), setFiles, [paths]);

  if (!accounts.length) return <NeedsAccount onClose={onClose} onNewAccount={onNewAccount} />;
  if (!files) return null;
  const bank = files.filter((f) => f.kind === "bank");
  const broker = files.filter((f) => f.kind !== "bank");
  const finish = (id?: number) => {
    onClose();
    onDone(id);
  };
  if (broker.length) {
    const next = (id: number) => (bank.length ? setFiles(bank) : finish(id));
    return <BrokerDialog files={broker} here={account} onClose={onClose} onDone={next} />;
  }
  const path = bank[0]?.path ?? "";
  return (
    <BankDialog
      key={path}
      path={path}
      left={bank.length - 1}
      account={account ?? (accounts.length === 1 ? accounts[0].id : undefined)}
      ask={ask}
      onClose={onClose}
      onDone={() => (bank.length > 1 ? setFiles(bank.slice(1)) : finish())}
    />
  );
}

const NeedsAccount = ({ onClose, onNewAccount }: { onClose: () => void; onNewAccount: () => void }) => (
  <Dialog
    title="Import a bank file"
    onClose={onClose}
    footer={
      <>
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn go" autoFocus onClick={onNewAccount}>
          Add an account
        </button>
      </>
    }
  >
    <div className="in-body">
      <p>Add the account this file belongs to first, then import into it.</p>
    </div>
  </Dialog>
);

// ---------- brokerage files ----------

interface HoldingsPreview {
  kind: "holdings";
  warnings: string[];
  date: string;
  value: number;
  holdings: { cash: boolean }[];
}
interface ActivityPreview {
  kind: "activity";
  warnings: string[];
  from: string;
  to: string;
  deposits: number;
  put_in: number;
  trades: number;
  already_there: number;
  bank_matches: number;
}
type BrokerPreview = HoldingsPreview | ActivityPreview;

/** What importing the file would do, in words. */
function says(p: BrokerPreview) {
  if (p.kind === "holdings") {
    const holdings = p.holdings.filter((h) => !h.cash).length;
    return `${plural(holdings, "holding")} and cash, worth ${money(p.value)} on ${day(p.date)}.`;
  }
  const fresh = [
    p.deposits && `${plural(p.deposits, "deposit")} adding up to ${money(p.put_in)}`,
    p.trades && plural(p.trades, "other transaction"),
  ]
    .filter(Boolean)
    .join(" and ");
  return [
    fresh ? `${fresh}, from ${day(p.from)} to ${day(p.to)}.` : "Nothing new.",
    p.bank_matches && `${plural(p.bank_matches, "deposit")} matched to a bank transfer you already have.`,
    p.already_there && `${p.already_there} already here will be skipped.`,
  ]
    .filter(Boolean)
    .join(" ");
}

interface BrokerDialogProps {
  files: Identified[];
  here?: number;
  onClose: () => void;
  onDone: (account: number) => void;
}
function BrokerDialog({ files, here, onClose, onDone }: BrokerDialogProps) {
  const [into, setInto] = useState<(number | "")[]>(files.map((f) => f.account_id ?? here ?? ""));
  /** For each file, its preview, or why it can't be read, or null without an account to put it in. */
  const [seen, setSeen] = useState<(BrokerPreview | string | null)[]>([]);
  const [busy, setBusy] = useState(false);
  const preview = (path: string, account_id: number | "") =>
    account_id ? run<BrokerPreview>("import_preview", { account_id, path }).catch((e) => sentence(String(e))) : null;
  useLatest(() => Promise.all(files.map((f, i) => preview(f.path, into[i]))), setSeen, [files, into]);

  const ready = seen.length === files.length && seen.every((s) => s && typeof s !== "string");
  const go = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (ready) go.current?.focus();
  }, [ready]);

  const pick = (at: number, account: number | "") => {
    setSeen([]);
    setInto(into.map((x, i) => (i === at ? account : x)));
  };
  const commit = async () => {
    setBusy(true);
    // Holdings first, because they carry the exchange rate.
    const all = files.map((f, i) => ({ ...f, to: into[i] as number }));
    const order = [...all.filter((f) => f.kind === "holdings"), ...all.filter((f) => f.kind === "activity")];
    for (const f of order) {
      if (!(await write("import_commit", { account_id: f.to, path: f.path }))) return setBusy(false);
    }
    if (order.length > 1) notify(`Imported ${order.length} files. Each one can be undone in History.`);
    onDone(order[0].to);
  };
  return (
    <Dialog
      title={files.length > 1 ? `Import ${files.length} BMO files` : "Import a BMO file"}
      className="wide"
      onClose={onClose}
      footer={
        <>
          <span className="grow" />
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn go" ref={go} disabled={!ready || busy} onClick={commit}>
            Import
          </button>
        </>
      }
    >
      <div className="in-body">
        {files.map((f, i) => (
          <BrokerFile key={f.path} file={f} into={into[i]} seen={seen[i]} onPick={(account) => pick(i, account)} />
        ))}
      </div>
    </Dialog>
  );
}

interface BrokerFileProps {
  file: Identified;
  into: number | "";
  seen?: BrokerPreview | string | null;
  onPick: (account: number | "") => void;
}
function BrokerFile({ file, into, seen, onPick }: BrokerFileProps) {
  const accounts = useAccounts();
  const preview = typeof seen === "string" ? null : seen;
  return (
    <div className="broker-file">
      <div>
        <b>{file.kind === "holdings" ? "Holdings" : "Transactions"}</b>
        <div className="hint cut" title={file.path}>
          {nameOf(file.path)}
        </div>
      </div>
      <label className="check">
        into <AccountSelect value={into} onChange={onPick} only={(a) => a.kind === "investment"} />
      </label>
      {typeof seen === "string" && <p className="note bad">{seen}</p>}
      {preview && <p>{says(preview)}</p>}
      {preview?.warnings.map((w) => (
        <p key={w} className="note">
          {w}
        </p>
      ))}
      {!into && !accounts.some((a) => a.kind === "investment") && (
        <p className="note">Add an investment account for this file first.</p>
      )}
    </div>
  );
}

// ---------- bank files ----------

interface BankDialogProps {
  path: string;
  /** How many more bank files come after this one. */
  left: number;
  account?: number;
  ask: () => void;
  onClose: () => void;
  onDone: () => void;
}
function BankDialog({ path, left, account, ask, onClose, onDone }: BankDialogProps) {
  const [into, setInto] = useState<number | "">(account ?? "");
  const [mapping, setMapping] = useState<Mapping>();
  const [preview, setPreview] = useState<Preview>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const read = () =>
    run<Preview>("import_preview", { account_id: into, path, mapping }).then(
      (p) => ({ preview: p, error: "" }),
      (e) => ({ preview: undefined, error: sentence(String(e)) }),
    );
  useLatest(
    () => (path && into ? read() : null),
    (r) => {
      setPreview(r.preview);
      setError(r.error);
    },
    [path, into, mapping],
  );

  const columns = mapping ?? preview?.mapping;
  const commit = async () => {
    setBusy(true);
    const r = await write("import_commit", { account_id: into, path, mapping });
    setBusy(false);
    if (r) onDone();
  };
  return (
    <Dialog
      title="Import a bank file"
      className="wide"
      onClose={onClose}
      footer={
        <>
          <span className="grow dim">
            {preview && !preview.new && "Everything in this file is already in Cilantro."}
          </span>
          {left > 0 && (
            <button className="btn quiet" onClick={onDone}>
              Skip this file, {left} more
            </button>
          )}
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn go" disabled={!preview?.new || busy} onClick={commit}>
            {preview?.new ? `Import ${plural(preview.new, "transaction")}` : "Import"}
          </button>
        </>
      }
    >
      <div className="in-body">
        <div className="form">
          <div className="field">
            <span>File</span>
            <span className="row">
              <button type="button" className="btn" onClick={ask}>
                Choose
              </button>
              <span className="grow cut" title={path}>
                {path ? nameOf(path) : <span className="dim">CSV, OFX or QFX</span>}
              </span>
            </span>
          </div>
          <Field label="Into account">
            <AccountSelect value={into} onChange={setInto} />
          </Field>
        </div>
        {error && <p className="note bad">{error}</p>}
        {preview && <BankPreview preview={preview} />}
        {preview && columns && <Columns header={preview.header ?? []} mapping={columns} onChange={setMapping} />}
      </div>
    </Dialog>
  );
}

function BankPreview({ preview: p }: { preview: Preview }) {
  return (
    <>
      {p.warnings.map((w) => (
        <p key={w} className="note">
          {sentence(w)}
        </p>
      ))}
      <p>
        {plural(p.new, "new transaction")} from {day(p.from)} to {day(p.to)}. {money(p.money_in)} in,{" "}
        {money(Math.abs(p.money_out))} out.
        {p.already_there > 0 && ` ${plural(p.already_there, "transaction")} already here will be skipped.`}
        {p.skipped.length > 0 && ` ${plural(p.skipped.length, "line")} couldn't be read.`}
      </p>
      <table>
        <tbody>
          {p.sample.slice(0, 8).map((r, i) => (
            <tr key={i} className={r.already_there ? "dim" : undefined}>
              <td style={{ whiteSpace: "nowrap" }}>{day(r.date)}</td>
              <td>{r.description}</td>
              <td className="dim">{r.already_there && "Already here"}</td>
              <td className="num">
                <Amount n={r.amount} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

/** Which column of a CSV is which, for when Cilantro guessed wrong. */
function Columns({
  header,
  mapping,
  onChange,
}: {
  header: string[];
  mapping: Mapping;
  onChange: (m: Mapping) => void;
}) {
  const [open, setOpen] = useState(false);
  const set = (x: Partial<Mapping>) => onChange({ ...mapping, ...x });
  // A file has either one amount column, or one for money out and another for money in.
  const setAmount = (amount: number | null) =>
    set(amount === null ? { amount } : { amount, debit: null, credit: null });
  const setSide = (side: "debit" | "credit", n: number | null) =>
    set({ [side]: n, amount: n === null ? mapping.amount : null });
  return (
    <div>
      <button className="btn quiet flush" onClick={() => setOpen(!open)}>
        {open ? "Hide columns" : "Something look wrong? Change the columns"}
      </button>
      {open && (
        <div className="form three">
          <ColumnSelect
            label="Date"
            header={header}
            value={mapping.date}
            onChange={(n) => set({ date: n ?? 0 })}
            required
          />
          <Field label="Date looks like">
            <select value={mapping.date_format} onChange={(e) => set({ date_format: e.target.value })}>
              {!FORMATS.some(([format]) => format === mapping.date_format) && <option>{mapping.date_format}</option>}
              {FORMATS.map(([format, example]) => (
                <option key={format} value={format}>
                  {example}
                </option>
              ))}
            </select>
          </Field>
          <ColumnSelect
            label="Description"
            header={header}
            value={mapping.description[0] ?? null}
            onChange={(n) => set({ description: n === null ? [] : [n] })}
            required
          />
          <ColumnSelect label="Amount" header={header} value={mapping.amount} onChange={setAmount} />
          <ColumnSelect label="Money out" header={header} value={mapping.debit} onChange={(n) => setSide("debit", n)} />
          <ColumnSelect
            label="Money in"
            header={header}
            value={mapping.credit}
            onChange={(n) => setSide("credit", n)}
          />
          <label className="check wide">
            <input type="checkbox" checked={mapping.flip_sign} onChange={(e) => set({ flip_sign: e.target.checked })} />
            Purchases are positive in this file
          </label>
        </div>
      )}
    </div>
  );
}

interface ColumnSelectProps {
  label: string;
  header: string[];
  value: number | null;
  onChange: (n: number | null) => void;
  required?: boolean;
}
const ColumnSelect = ({ label, header, value, onChange, required }: ColumnSelectProps) => (
  <Field label={label}>
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}>
      {!required && <option value="">None</option>}
      {header.map((name, i) => (
        <option key={i} value={i}>
          {name || `Column ${i + 1}`}
        </option>
      ))}
    </select>
  </Field>
);
