// Ticking off bank transactions as deposits.
import { useState } from "react";
import { type Account, day, money, useRead, write } from "../../api";
import { type Column, type Filters, Grid, type Sort, active, sift } from "../../grid";
import { Amount, FormDialog } from "../../parts";

/** A bank transaction that could be a deposit, and the ones typed in for the same amount. */
interface Possible {
  id: number;
  date: string;
  payee: string;
  account: string;
  amount: number;
  likely: boolean;
  same_as: { deposit_id: number; date: string }[];
}
/** What's ticked, by transaction. `typed` is the deposit it stands for, or null for a separate one. */
type Picked = Map<number, { t: Possible; typed: number | null }>;

/** The typed deposits this could be. Each one can only be matched once. */
const free = (picked: Picked, t: Possible) =>
  t.same_as.filter((d) => ![...picked].some(([id, p]) => id !== t.id && p.typed === d.deposit_id));

const pick = (picked: Picked, t: Possible, typed: number | null) => new Map(picked).set(t.id, { t, typed });
const tick = (picked: Picked, t: Possible) => pick(picked, t, free(picked, t)[0]?.deposit_id ?? null);
function untick(picked: Picked, t: Possible) {
  const next = new Map(picked);
  next.delete(t.id);
  return next;
}
const toggle = (picked: Picked, t: Possible) => (picked.has(t.id) ? untick(picked, t) : tick(picked, t));

function columnsFor(
  all: Possible[],
  picked: Picked,
  setPicked: (p: Picked) => void,
  currency: string,
): Column<Possible>[] {
  const accounts = [...new Set(all.map((t) => t.account))].sort().map((a) => ({ id: a, label: a }));
  return [
    {
      key: "tick",
      label: null,
      width: "16px",
      cell: (t) => (
        <input
          type="checkbox"
          aria-label={`${t.payee}, ${day(t.date)}`}
          checked={picked.has(t.id)}
          onClick={(e) => e.stopPropagation()}
          onChange={() => setPicked(toggle(picked, t))}
        />
      ),
    },
    {
      key: "date",
      label: "Date",
      kind: "date",
      width: "104px",
      value: (t) => t.date,
      cell: (t) => <span className="dim">{day(t.date)}</span>,
    },
    {
      key: "payee",
      label: "Payee",
      kind: "text",
      width: "minmax(0, 1fr)",
      value: (t) => t.payee,
      cell: (t) => (
        <span className="row">
          <span className="cut">{t.payee}</span>
          {t.likely && <span className="tag on">Likely</span>}
          {picked.has(t.id) && t.same_as.length > 0 && (
            <CountAs t={t} picked={picked} onChange={(typed) => setPicked(pick(picked, t, typed))} />
          )}
        </span>
      ),
    },
    {
      key: "account",
      label: "Account",
      kind: "choice",
      width: "minmax(0, 130px)",
      choices: accounts,
      value: (t) => t.account,
      cell: (t) => <span className="dim">{t.account}</span>,
    },
    {
      key: "amount",
      label: "Amount",
      kind: "number",
      width: "128px",
      value: (t) => t.amount,
      cell: (t) => <Amount n={t.amount} currency={currency} />,
    },
  ];
}

/** Whether a ticked transaction is one you already typed in, or another deposit. */
function CountAs({ t, picked, onChange }: { t: Possible; picked: Picked; onChange: (typed: number | null) => void }) {
  return (
    <select
      aria-label="Count it as"
      value={picked.get(t.id)?.typed ?? ""}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}
    >
      {free(picked, t).map((d) => (
        <option key={d.deposit_id} value={d.deposit_id}>
          Same as the one you typed in for {day(d.date)}
        </option>
      ))}
      <option value="">A separate deposit</option>
    </select>
  );
}

export function MatchDialog({
  account,
  deposited,
  onClose,
}: {
  account: Account;
  deposited: number;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [filters, setFilters] = useState<Filters>({});
  const [sort, setSort] = useState<Sort | null>(null);
  const [picked, setPicked] = useState<Picked>(new Map());
  const [always, setAlways] = useState(false);
  const { data } = useRead<{ total: number; transactions: Possible[] }>("deposit_candidates", {
    account_id: account.id,
    text: text || undefined,
    limit: 1_000_000,
  });

  const all = data?.transactions ?? [];
  const columns = columnsFor(all, picked, setPicked, account.currency);
  const rows = sift(all, columns, filters, sort);
  const every = rows.length > 0 && rows.every((t) => picked.has(t.id));
  const tickAll = () => {
    if (every) return setPicked(rows.reduce(untick, picked));
    setPicked(rows.filter((t) => !picked.has(t.id)).reduce(tick, picked));
  };
  columns[0].label = (
    <input
      type="checkbox"
      aria-label="Tick every one shown"
      title="Tick every one shown"
      checked={every}
      disabled={!rows.length}
      onChange={tickAll}
    />
  );

  const narrowed = !!text || active(columns, filters).length > 0;
  const clear = () => {
    setText("");
    setFilters({});
  };
  // Ones already typed in are in the total, so only separate ones add to it.
  const total = [...picked.values()].reduce((n, p) => (p.typed ? n : n - p.t.amount), deposited);
  const save = async () => {
    if (!picked.size) return null;
    const matches = [...picked.values()].map((p) => ({ transaction_id: p.t.id, deposit_id: p.typed ?? undefined }));
    return write("deposit_match", { account_id: account.id, always, matches });
  };
  const own = (n: number) => money(n, account.currency);

  return (
    <FormDialog
      title={`Match bank transactions to ${account.name}`}
      action={picked.size ? `Match ${picked.size}` : "Match"}
      onClose={onClose}
      className="wide"
      onSave={save}
      extra={
        <span className="hint">
          {picked.size ? (
            <>
              Put in goes from {own(deposited)} to <b>{own(total)}</b>
            </>
          ) : (
            "Tick the ones that belong here."
          )}
        </span>
      }
    >
      <div className="row">
        <input
          autoFocus
          type="search"
          className="grow"
          placeholder="Search by name or amount"
          aria-label="Search bank transactions"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.preventDefault();
          }}
        />
        {narrowed && (
          <button type="button" className="btn quiet" onClick={clear}>
            Clear all
          </button>
        )}
      </div>
      <Grid
        columns={columns}
        rows={rows}
        id={(t) => t.id}
        filters={filters}
        setFilters={setFilters}
        sort={sort}
        setSort={setSort}
        height={430}
        chosen={(t) => picked.has(t.id)}
        onClick={(_, index) => setPicked(toggle(picked, rows[index]))}
        empty={data && (narrowed ? "Nothing unfiled matches." : "Every bank transaction is already filed.")}
      />
      <label className="check">
        <input type="checkbox" checked={always} onChange={(e) => setAlways(e.target.checked)} />
        Put future ones from the same payees here automatically
      </label>
    </FormDialog>
  );
}
