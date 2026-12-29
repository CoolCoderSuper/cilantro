// Transactions waiting for a decision, one shop at a time.
import { type PointerEvent, type UIEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Group, type Tx, day, money, plural, undoLast, useCurrency, useRead, write } from "../api";
import { Amount, FilePicker, useKeys } from "../parts";
import { BillDialog } from "./bills";

const ALL = 1_000_000;
/** The shop and the direction, which stay the same while its transactions are filed one by one. */
const keyOf = (g?: Group) => g && `${g.merchant_id}${g.transactions[0].amount < 0}`;

/** Draws a long list a bit at a time, always past the bottom of what you can see. */
function useMore(at: number, key?: string) {
  const [n, setN] = useState(80);
  useEffect(() => setN(80), [key]);
  return {
    shown: Math.max(n, at + 40),
    onScroll: ({ currentTarget: b }: UIEvent) => {
      if (b.scrollHeight - b.scrollTop - b.clientHeight < 800) setN(Math.max(n, at + 40) + 80);
    },
  };
}

/** The edge between the list and the side panel. Drag it to resize, double-click for the usual width. */
function Grip() {
  const ref = useRef<HTMLDivElement>(null);
  const set = (px: string | null) => ref.current!.parentElement!.style.setProperty("--side", px);
  useLayoutEffect(() => set(localStorage.getItem("inbox-side")), []);
  const drag = (e: PointerEvent) => {
    if (!ref.current!.hasPointerCapture(e.pointerId)) return;
    const box = ref.current!.parentElement!.getBoundingClientRect();
    const px = `${Math.round(Math.max(280, Math.min(box.width - 360, box.right - e.clientX)))}px`;
    set(px);
    localStorage.setItem("inbox-side", px);
  };
  return (
    <div
      className="side-edge"
      ref={ref}
      role="separator"
      aria-orientation="vertical"
      aria-label="Side panel width"
      onPointerDown={(e) => {
        if (e.button === 0) {
          e.preventDefault();
          ref.current!.setPointerCapture(e.pointerId);
        }
      }}
      onPointerMove={drag}
      onDoubleClick={() => {
        set(null);
        localStorage.removeItem("inbox-side");
      }}
    />
  );
}

/** Confident enough to accept along with the others. */
const sure = (g: Group) => g.suggested_category_id !== null && (g.confidence ?? 0) >= 0.8;
/** Two transactions that look like one transfer. */
interface Pair {
  from: Tx;
  to: Tx;
}

/** Where the keys are: in the list of shops, or inside one shop's transactions. */
function usePlace(groups: Group[]) {
  const [at, setAt] = useState(0);
  const [inside, setInside] = useState<null | { key?: string; at: number }>(null);
  // Filing one transaction can reorder the shops, so stay with the one you're inside.
  const kept = inside ? groups.findIndex((g) => keyOf(g) === inside.key) : -1;
  const index = kept >= 0 ? kept : Math.min(at, Math.max(groups.length - 1, 0));
  const group: Group | undefined = groups[index];
  const key = keyOf(group);
  /** Which of the shop's transactions, or -1 when outside. */
  const line = kept >= 0 ? Math.min(inside!.at, group!.count - 1) : -1;
  useEffect(() => setInside((x) => (x?.key === key ? x : null)), [key]);

  const within = (n: number, count: number) => Math.max(0, Math.min(count - 1, n));
  const goTo = (n: number) => {
    setAt(n);
    setInside(null);
  };
  const enter = (n: number) => {
    setAt(index);
    setInside({ key, at: n });
  };
  const move = (n: number) => {
    if (line >= 0) setInside({ key, at: within(line + n, group!.count) });
    else setAt(within(index + n, groups.length));
  };
  return { index, group, key, line, goTo, enter, move, leave: () => goTo(index) };
}

interface InboxProps {
  /** Whether there are no transactions anywhere yet. */
  empty: boolean;
  hasAccounts: boolean;
  onImport: () => void;
  onAccount: () => void;
}
export function Inbox(props: InboxProps) {
  const { data } = useRead<{ waiting: number; groups: Group[] }>("inbox_list", { limit: ALL, each: ALL });
  const pairs = useRead<{ candidates: Pair[] }>("transfer_candidates").data?.candidates ?? [];
  const [ticked, setTicked] = useState<number | null>(null);
  const [dialog, setDialog] = useState<null | "file" | "bill">(null);
  const groups = data?.groups ?? [];
  const place = usePlace(groups);
  const { group: g, line } = place;
  useEffect(() => setTicked(null), [place.key]);

  // Ticking one transaction files it alone. Otherwise the whole shop goes together.
  const only = g?.transactions.some((t) => t.id === ticked) ? ticked : null;
  const ids = g ? (only ? [only] : g.transaction_ids) : [];
  const pair = pairs.find((p) => ids.includes(p.from.id) || ids.includes(p.to.id));

  const tick = () => {
    const t = g?.transactions[line];
    if (t && g!.count > 1) setTicked(only === t.id ? null : t.id);
  };
  const enter = () => {
    if (g && line < 0) place.enter(0);
  };
  const acts: Acts = {
    file: () => {
      if (g) setDialog("file");
    },
    accept: () => {
      if (g?.suggested_category_id) void write("inbox_accept", { transaction_ids: ids });
      else acts.file();
    },
    bill: () => {
      if (g?.merchant_id) setDialog("bill");
    },
    never: () => {
      if (g?.merchant_id && !g.never_bill) void write("not_a_bill", { merchant_id: g.merchant_id });
    },
    link: () => {
      if (pair) void write("transfer_link", { transaction_ids: [pair.from.id, pair.to.id] });
    },
  };
  useKeys({
    j: () => place.move(1),
    ArrowDown: () => place.move(1),
    k: () => place.move(-1),
    ArrowUp: () => place.move(-1),
    l: enter,
    ArrowRight: enter,
    h: place.leave,
    ArrowLeft: place.leave,
    Escape: place.leave,
    x: tick,
    " ": tick,
    Enter: acts.accept,
    c: acts.file,
    b: acts.bill,
    n: acts.never,
    t: acts.link,
    u: () => void undoLast(),
  });

  if (!data) return null;
  if (!g) return <Empty {...props} />;
  const close = () => setDialog(null);
  const [newest] = g.transactions;
  return (
    <>
      <header className="head">
        <h1>{plural(data.waiting, "transaction")} to review</h1>
        <AcceptSure groups={groups.filter(sure)} />
      </header>
      <div className="inbox">
        <Queue groups={groups} at={place.index} chosen={place.key} away={line >= 0} onPick={place.goTo} />
        <Grip />
        <aside className="detail">
          <About g={g} pair={pair} />
          <Buttons g={g} one={only !== null} pair={pair} acts={acts} />
          <Lines
            g={g}
            chosen={place.key}
            line={line}
            only={only}
            onTick={(t, n, on) => {
              setTicked(on ? t.id : null);
              place.enter(n);
            }}
          />
        </aside>
      </div>
      {dialog === "file" && <FilePicker onClose={close} txs={g.transactions.filter((t) => ids.includes(t.id))} />}
      {dialog === "bill" && g.merchant_id && (
        <BillDialog
          onClose={close}
          from={{
            merchant_id: g.merchant_id,
            name: g.merchant,
            amount: newest.amount,
            last: newest.date,
            account_id: newest.account_id,
          }}
        />
      )}
    </>
  );
}

function AcceptSure({ groups }: { groups: Group[] }) {
  if (groups.length < 2) return null;
  const accept = () => write("inbox_accept", { transaction_ids: groups.flatMap((g) => g.transaction_ids) });
  return (
    <button className="btn" onClick={() => void accept()}>
      Accept {groups.length} confident suggestions
    </button>
  );
}

function Empty({ empty, hasAccounts, onImport, onAccount }: InboxProps) {
  if (!empty)
    return (
      <div className="empty">
        <h1>Nothing to review</h1>
        <p>Every transaction has a category. New ones that Cilantro can't file on its own will show up here.</p>
        <button className="btn" onClick={onImport}>
          Import a bank file
        </button>
      </div>
    );
  if (!hasAccounts)
    return (
      <div className="empty">
        <h1>Start with an account</h1>
        <p>
          Add a bank account, card, investment or loan. Then import a file from your bank, or add transactions by hand.
        </p>
        <button className="btn go" onClick={onAccount}>
          Add an account
        </button>
      </div>
    );
  return (
    <div className="empty">
      <h1>Import your first bank file</h1>
      <p>
        Download a CSV, OFX or QFX file from your bank's website, then drop it anywhere on this window. Cilantro works
        out the columns and skips anything it already has.
      </p>
      <button className="btn go" onClick={onImport}>
        Choose a file
      </button>
    </div>
  );
}

// ---------- the list of shops ----------

interface QueueProps {
  groups: Group[];
  at: number;
  chosen?: string;
  away: boolean;
  onPick: (n: number) => void;
}
/** `away` means the keys are in the side panel. */
function Queue({ groups, at, chosen, away, onPick }: QueueProps) {
  const ref = useRef<HTMLDivElement>(null);
  const { shown, onScroll } = useMore(at);
  useEffect(() => {
    ref.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [at, chosen]);
  return (
    <div className="queue" ref={ref} onScroll={onScroll} role="listbox" aria-label="Merchants to review">
      {groups.slice(0, shown).map((g, n) => (
        <button
          key={g.transaction_ids[0]}
          role="option"
          aria-selected={n === at}
          tabIndex={-1}
          className={away ? "group away" : "group"}
          onClick={() => onPick(n)}
        >
          <Shop g={g} />
        </button>
      ))}
    </div>
  );
}

function Shop({ g }: { g: Group }) {
  const currency = useCurrency();
  const [newest] = g.transactions,
    date = day(newest.date);
  return (
    <>
      <span className="cut">
        <b className="cut">{g.merchant}</b>
        <small>{g.count > 1 ? `${g.count} transactions, latest ${date}` : `${date}, ${newest.account}`}</small>
      </span>
      <span className="cut">
        {g.suggested ? (
          <span className={sure(g) ? "tag on" : "tag"}>
            <span className="cut">{g.suggested}</span>
          </span>
        ) : (
          <small>No suggestion</small>
        )}
      </span>
      <span className="num">
        <Amount n={g.sum} currency={currency(newest.account_id)} />
      </span>
    </>
  );
}

// ---------- the side panel ----------

function About({ g, pair }: { g: Group; pair?: Pair }) {
  const currency = useCurrency();
  return (
    <>
      <div>
        <h1>{g.merchant}</h1>
        <p className="dim">
          {plural(g.count, "transaction")}, {money(Math.abs(g.sum), currency(g.transactions[0].account_id))}{" "}
          {g.sum < 0 ? "out" : "in"}
        </p>
      </div>
      {g.suggested && g.reason && (
        <p className="hint">
          {g.suggested}, because {g.reason.charAt(0).toLowerCase() + g.reason.slice(1)}
        </p>
      )}
      {pair && (
        <p className="note">
          This looks like a transfer. {pair.from.account} sent {money(Math.abs(pair.from.amount))} on{" "}
          {day(pair.from.date)}, and {pair.to.account} received it on {day(pair.to.date)}.
        </p>
      )}
    </>
  );
}

type Acts = Record<"file" | "accept" | "bill" | "never" | "link", () => void>;
/** `one` means a single transaction is ticked. */
function Buttons({ g, one, pair, acts }: { g: Group; one: boolean; pair?: Pair; acts: Acts }) {
  const many = g.count > 1 ? `all ${g.count} ` : "";
  return (
    <div className="acts">
      {g.suggested && (
        <button className="btn go" onClick={acts.accept}>
          <span className="cut">
            File {one ? "this one " : many}as {g.suggested}
          </span>
          <kbd>Enter</kbd>
        </button>
      )}
      <button className={g.suggested ? "btn" : "btn go"} onClick={acts.file}>
        {g.suggested ? "Choose something else" : "Choose a category"}
        <kbd>{g.suggested ? "C" : "Enter"}</kbd>
      </button>
      {pair && (
        <button className="btn" onClick={acts.link}>
          Link as a transfer<kbd>T</kbd>
        </button>
      )}
      {g.merchant_id && !g.never_bill && (
        <>
          <button className="btn" onClick={acts.bill}>
            This is a bill<kbd>B</kbd>
          </button>
          <button className="btn" onClick={acts.never}>
            Never a bill<kbd>N</kbd>
          </button>
        </>
      )}
    </div>
  );
}

interface LinesProps {
  g: Group;
  chosen?: string;
  line: number;
  only: number | null;
  onTick: (t: Tx, n: number, on: boolean) => void;
}
/** Every transaction from the shop. */
function Lines({ g, chosen, line, only, onTick }: LinesProps) {
  const ref = useRef<HTMLDivElement>(null);
  const currency = useCurrency();
  const { shown, onScroll } = useMore(line, chosen);
  useEffect(() => {
    ref.current?.scrollTo(0, 0);
  }, [chosen]);
  useEffect(() => {
    ref.current?.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest" });
  }, [line, chosen]);
  return (
    <div className="lines" ref={ref} onScroll={onScroll}>
      {g.transactions.slice(0, shown).map((t, n) => (
        <label key={t.id} aria-current={n === line || undefined}>
          {g.count > 1 && (
            <input
              type="checkbox"
              title="Only file this one"
              checked={only === t.id}
              onChange={(e) => onTick(t, n, e.target.checked)}
            />
          )}
          <span className="grow">
            <span className="cut" title={t.description}>
              {t.description}
            </span>
            <span className="dim">
              {day(t.date)}, {t.account}
            </span>
          </span>
          <span className="num">
            <Amount n={t.amount} currency={currency(t.account_id)} />
          </span>
        </label>
      ))}
    </div>
  );
}
