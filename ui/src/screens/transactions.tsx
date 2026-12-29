// The list of transactions, on its own page and on each account's.
import { useInfiniteQuery } from "@tanstack/react-query";
import { type MouseEvent, type Ref, useCallback, useDeferredValue, useRef, useState } from "react";
import { type Tx, day, money, plural, run, undoLast, useAccounts, useCategories, useCurrency, write } from "../api";
import { SplitDialog, TransactionDialog } from "../dialogs";
import { type Column, type Filters, Grid, type Sort, active, categoryChoices, dates, sizes } from "../grid";
import { Amount, Dialog, FilePicker, useKeys } from "../parts";

type Action = "file" | "edit" | "split" | "delete";
const PAGE = 200;

function label(t: Tx) {
  const way = t.amount < 0 ? "To" : "From";
  if (t.transfer_account) return `${way} ${t.transfer_account}`;
  if (t.splits.length > 1) return t.splits.map((s) => s.category ?? s.to_account ?? "None").join(", ");
  const [s] = t.splits;
  return s?.category ?? (s?.to_account ? `${way} ${s.to_account}` : null);
}

/** The grid's filters in the words transaction_search uses. */
function search(columns: Column<Tx>[], f: Filters, sort: Sort) {
  const on = new Set(active(columns, f).map((c) => c.key));
  const [payee, category, account, amount, date] = ["payee", "category", "account", "amount", "date"].map((key) =>
    on.has(key) ? f[key] : undefined,
  );
  const size = amount && sizes(amount),
    when = date && dates(date);
  return {
    payee: payee && { how: payee.op, text: payee.a },
    categories: category && { ids: category.ids, not: category.op === "not", exact: true },
    accounts: account && { ids: account.ids, not: account.op === "not", exact: true },
    direction: amount?.way,
    min: size?.from,
    max: size?.to,
    from: when?.from,
    to: when?.to,
    sort: sort.by,
    descending: sort.down,
  };
}

/** A page at a time, with the total and sum of everything that matches. */
function useSearch(query: object) {
  const { data, fetchNextPage, hasNextPage, isFetchingNextPage } = useInfiniteQuery({
    queryKey: ["transaction_search", query],
    queryFn: ({ pageParam }) => run<Page>("transaction_search", { ...query, limit: PAGE, offset: pageParam }),
    initialPageParam: 0,
    getNextPageParam: (last, all) => (all.length * PAGE < last.total ? all.length * PAGE : undefined),
    placeholderData: (old) => old,
  });
  const more = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  return { found: data?.pages[0], rows: data?.pages.flatMap((p) => p.transactions) ?? [], more };
}
interface Page {
  total: number;
  sum: number;
  transactions: Tx[];
}

/** The row the keys are on, and any that are marked. Actions apply to the marked ones, or to that row. */
function useSelection(rows: Tx[]) {
  const [at, setAt] = useState(0);
  const [marked, setMarked] = useState<Set<number>>(new Set());
  const none = () => setMarked(new Set());
  const toggle = (id: number) => {
    const next = new Set(marked);
    if (!next.delete(id)) next.add(id);
    setMarked(next);
  };
  return {
    at,
    setAt,
    marked,
    none,
    chosen: marked.size ? rows.filter((r) => marked.has(r.id)) : rows.slice(at, at + 1),
    move: (n: number) => setAt(Math.max(0, Math.min(rows.length - 1, at + n))),
    mark: () => {
      if (rows[at]) toggle(rows[at].id);
    },
    click: (e: MouseEvent, index: number) => {
      setAt(index);
      if (e.ctrlKey || e.metaKey) return toggle(rows[index].id);
      if (!e.shiftKey) return none();
      const between = rows.slice(Math.min(at, index), Math.max(at, index) + 1);
      setMarked(new Set(between.map((r) => r.id)));
    },
    reset: () => {
      setAt(0);
      none();
    },
  };
}

/** `account` is set on an account's own page, where the Account column would say the same thing on every row. */
function useColumns(account: number | undefined, onCategory: (t: Tx, index: number) => void) {
  const currency = useCurrency();
  const categories = useCategories();
  const accounts = useAccounts();
  const columns: (Column<Tx> | false)[] = [
    {
      key: "date",
      label: "Date",
      kind: "date",
      width: "104px",
      cell: (t) => <span className="dim">{day(t.date)}</span>,
    },
    {
      key: "payee",
      label: "Payee",
      kind: "text",
      width: "minmax(0, 1.5fr)",
      cell: (t) => (
        <span title={t.description}>
          {t.payee}
          {t.memo && <span className="dim"> {t.memo}</span>}
        </span>
      ),
    },
    {
      key: "category",
      label: "Category",
      kind: "choice",
      width: "minmax(0, 1fr)",
      choices: [
        { id: 0, label: "No category yet" },
        { id: -1, label: "Moved between accounts" },
        ...categoryChoices(categories),
      ],
      cell: (t, index) => <CategoryCell t={t} onOpen={() => onCategory(t, index)} />,
    },
    !account && {
      key: "account",
      label: "Account",
      kind: "choice",
      width: "minmax(0, 130px)",
      choices: accounts.map((a) => ({ id: a.id, label: a.name })),
      cell: (t) => <span className="dim">{t.account}</span>,
    },
    {
      key: "amount",
      label: "Amount",
      kind: "number",
      width: "128px",
      cell: (t) => <Amount n={t.amount} currency={currency(t.account_id)} />,
    },
  ];
  return columns.filter((c) => c !== false);
}

const CategoryCell = ({ t, onOpen }: { t: Tx; onOpen: () => void }) => (
  <button
    tabIndex={-1}
    className="cat cut"
    onDoubleClick={(e) => e.stopPropagation()}
    onClick={(e) => {
      e.stopPropagation();
      onOpen();
    }}
  >
    {label(t) ?? <span className="dim">{t.suggested ? `${t.suggested}?` : "Choose a category"}</span>}
  </button>
);

export function Transactions({ title, account, onAdd }: { title?: string; account?: number; onAdd?: () => void }) {
  const [text, setText] = useState("");
  const wanted = useDeferredValue(text);
  const [filters, setFilters] = useState<Filters>({});
  const [sort, setSort] = useState<Sort>({ by: "date", down: true });
  const [dialog, setDialog] = useState<null | { what: Action; txs: Tx[] }>(null);
  const find = useRef<HTMLInputElement>(null);

  const columns = useColumns(account, (t, index) => {
    selection.setAt(index);
    setDialog({ what: t.splits.length > 1 ? "split" : "file", txs: [t] });
  });
  const { found, rows, more } = useSearch({
    ...search(columns, filters, sort),
    text: wanted || undefined,
    ...(account && { accounts: { ids: [account] } }),
  });
  const selection = useSelection(rows);
  const { at, marked, chosen, move, mark } = selection;

  /** Runs f, then starts again from the top, since the rows are about to change. */
  const afresh =
    <A extends unknown[]>(f: (...args: A) => void) =>
    (...args: A) => {
      f(...args);
      selection.reset();
    };
  const act = (what: Action) => () => {
    const works = chosen.length === 1 || (chosen.length > 1 && (what === "file" || what === "delete"));
    if (works) setDialog({ what, txs: chosen });
  };
  useKeys({
    j: () => move(1),
    ArrowDown: () => move(1),
    PageDown: () => move(15),
    k: () => move(-1),
    ArrowUp: () => move(-1),
    PageUp: () => move(-15),
    x: mark,
    " ": mark,
    Escape: selection.none,
    c: act("file"),
    Enter: act("edit"),
    s: act("split"),
    Delete: act("delete"),
    "/": () => find.current?.focus(),
    u: () => void undoLast(),
  });

  return (
    <>
      {title && (
        <header className="head">
          <h1>{title}</h1>
          {onAdd && (
            <button className="btn" onClick={onAdd}>
              Add a transaction<kbd>A</kbd>
            </button>
          )}
        </header>
      )}
      <div className="filters">
        <SearchBox ref={find} value={text} onChange={afresh(setText)} />
        {(text || active(columns, filters).length > 0) && (
          <button
            className="btn quiet"
            onClick={afresh(() => {
              setText("");
              setFilters({});
            })}
          >
            Clear all
          </button>
        )}
      </div>
      <Grid
        columns={columns}
        rows={rows}
        id={(t) => t.id}
        filters={filters}
        setFilters={afresh(setFilters)}
        sort={sort}
        setSort={afresh(setSort)}
        at={at}
        chosen={(t, index) => marked.has(t.id) || index === at}
        onClick={selection.click}
        onDoubleClick={(t) => setDialog({ what: "edit", txs: [t] })}
        onNearEnd={more}
        empty={found && "No transactions match."}
      />
      <footer className="bar">
        <Summary found={found} marked={marked.size} chosen={chosen} account={account ?? onlyAccount(filters)} />
        <span className="grow" />
        <TransferButton chosen={chosen} marked={marked} />
        <button className="btn quiet" disabled={!chosen.length} onClick={act("file")}>
          Categorize<kbd>C</kbd>
        </button>
        <button className="btn quiet" disabled={chosen.length !== 1} onClick={act("split")}>
          Split<kbd>S</kbd>
        </button>
        <button className="btn quiet" disabled={chosen.length !== 1} onClick={act("edit")}>
          Edit<kbd>Enter</kbd>
        </button>
        <button className="btn quiet" disabled={!chosen.length} onClick={act("delete")}>
          Delete
        </button>
      </footer>
      {dialog && <ActionDialog {...dialog} onClose={() => setDialog(null)} onDone={selection.none} />}
    </>
  );
}

function SearchBox({
  ref,
  value,
  onChange,
}: {
  ref: Ref<HTMLInputElement>;
  value: string;
  onChange: (text: string) => void;
}) {
  return (
    <input
      ref={ref}
      type="search"
      className="grow"
      style={{ minWidth: 180 }}
      placeholder="Search payee, bank text, note or amount"
      aria-label="Search"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        // Hands the keys back to the list.
        if (!["Escape", "Enter", "ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        e.currentTarget.blur();
      }}
    />
  );
}

/** The account every row is in when the filter allows just one, whose currency the sum is in. */
const onlyAccount = ({ account }: Filters) =>
  account?.op === "is" && account.ids?.length === 1 ? Number(account.ids[0]) : undefined;

/** How many transactions and how much, for the marked ones or for everything that matches. */
function Summary({ found, marked, chosen, account }: { found?: Page; marked: number; chosen: Tx[]; account?: number }) {
  const currency = useCurrency();
  const show = (n: number) => money(n, account ? currency(account) : "CAD");
  if (marked) {
    return (
      <span className="dim">
        {marked} selected, {show(chosen.reduce((n, t) => n + t.amount, 0))}
      </span>
    );
  }
  return <span className="dim">{found && `${plural(found.total, "transaction")}, ${show(found.sum)}`}</span>;
}

function TransferButton({ chosen, marked }: { chosen: Tx[]; marked: Set<number> }) {
  const linked = chosen.find((t) => t.transfer_id);
  if (linked) {
    const unlink = () => write("transfer_unlink", { transaction_id: linked.id });
    return (
      <button className="btn quiet" onClick={() => void unlink()}>
        Unlink transfer
      </button>
    );
  }
  if (marked.size !== 2) return null;
  const link = () => write("transfer_link", { transaction_ids: [...marked] });
  return (
    <button className="btn quiet" onClick={() => void link()}>
      Link as a transfer
    </button>
  );
}

interface ActionDialogProps {
  what: Action;
  txs: Tx[];
  onClose: () => void;
  onDone: () => void;
}
function ActionDialog({ what, txs, onClose, onDone }: ActionDialogProps) {
  if (what === "file") return <FilePicker txs={txs} onClose={onClose} onDone={onDone} />;
  if (what === "edit") return <TransactionDialog tx={txs[0]} onClose={onClose} />;
  if (what === "split") return <SplitDialog tx={txs[0]} onClose={onClose} />;
  const remove = async () => {
    onClose();
    if (await write("transaction_delete", { transaction_ids: txs.map((t) => t.id) })) onDone();
  };
  return (
    <Dialog
      title={`Delete ${plural(txs.length, "transaction")}?`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Keep
          </button>
          <button className="btn bad" data-focus onClick={() => void remove()}>
            Delete
          </button>
        </>
      }
    >
      <div className="in-body">
        <p>You can bring {txs.length === 1 ? "it" : "them"} back from History.</p>
      </div>
    </Dialog>
  );
}
