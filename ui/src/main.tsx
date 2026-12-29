import "@fontsource-variable/hanken-grotesk";
import "./app.css";
import icon from "../../assets/icon.svg";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { type Account, money, notify, queries, sentence, undoLast, useAccounts, useRead, useToast, write } from "./api";
import { AccountDialog, TransactionDialog } from "./dialogs";
import { ImportDialog } from "./import";
import { type Option, Picker, useKeys } from "./parts";
import { AccountPage } from "./screens/account";
import { Bills } from "./screens/bills";
import { History } from "./screens/history";
import { Inbox } from "./screens/inbox";
import { Reports } from "./screens/reports";
import { Settings } from "./screens/settings";
import { Transactions } from "./screens/transactions";

type Route =
  { page: "inbox" | "transactions" | "bills" | "reports" | "history" | "settings" } | { page: "account"; id: number };
type Open =
  | null
  | { what: "palette" }
  | { what: "account"; account?: Account }
  | { what: "add"; account?: number }
  | { what: "import"; paths?: string[]; account?: number };

const PAGES = [
  ["inbox", "Inbox"],
  ["transactions", "Transactions"],
  ["bills", "Bills"],
  ["reports", "Reports"],
  ["history", "History"],
  ["settings", "Settings"],
] as const;
const GROUPS: [string, Account["kind"][]][] = [
  ["Cash", ["chequing", "savings", "cash"]],
  ["Credit cards", ["credit"]],
  ["Investments", ["investment"]],
  ["Loans", ["loan"]],
  ["Property", ["asset"]],
];

interface Status {
  inbox_waiting: number;
  transactions: number;
  file: string;
}

/** Opens the import window when files are dropped anywhere. True while they're being dragged over. */
function useFileDrop(onDrop: (paths: string[]) => void) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const drag = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      // Leaving one element for another inside the window isn't leaving the window.
      const still = e.type === "dragleave" && e.relatedTarget !== null;
      setDragging(e.type === "dragenter" || e.type === "dragover" || still);
      const files = e.type === "drop" ? [...e.dataTransfer.files] : [];
      if (files.length) onDrop(files.map(window.cilantro.pathOf));
    };
    const events = ["dragenter", "dragover", "dragleave", "drop"] as const;
    for (const name of events) window.addEventListener(name, drag);
    return () => {
      for (const name of events) window.removeEventListener(name, drag);
    };
  }, []);
  return dragging;
}

/** Ctrl K and Ctrl Z, which work on every page. */
function useShortcuts(onFind: () => void) {
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const key = e.key.toLowerCase(),
        typing = (e.target as HTMLElement).closest("input, textarea");
      if (key === "k") {
        e.preventDefault();
        if (!document.querySelector("dialog[open]")) onFind();
      }
      if (key === "z" && !typing) {
        e.preventDefault();
        void undoLast();
      }
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
}

/** News from outside this window, such as an agent working in another process. */
function useNews() {
  useEffect(() => {
    const stops = [
      window.cilantro.onChanged(() => void queries.invalidateQueries()),
      window.cilantro.onProblem((text) => notify(sentence(text), { bad: true })),
    ];
    return () => stops.forEach((stop) => stop());
  }, []);
}

function App() {
  const [route, setRoute] = useState<Route>({ page: "inbox" });
  const [open, setOpen] = useState<Open>(null);
  const accounts = useAccounts();
  const status = useRead<Status>("status").data;
  const here = route.page === "account" ? route.id : undefined;
  const actions: Actions = {
    find: () => setOpen({ what: "palette" }),
    add: () => setOpen(accounts.length ? { what: "add", account: here } : { what: "account" }),
    load: () => setOpen({ what: "import", account: here }),
    newAccount: () => setOpen({ what: "account" }),
    edit: (account) => setOpen({ what: "account", account }),
  };
  useNews();
  useShortcuts(actions.find);
  const dragging = useFileDrop((paths) => setOpen({ what: "import", paths }));
  useKeys({
    ...Object.fromEntries(PAGES.map(([page], i) => [String(i + 1), () => setRoute({ page })])),
    a: actions.add,
    i: actions.load,
  });
  return (
    <div className="app">
      <Sidebar route={route} go={setRoute} accounts={accounts} waiting={status?.inbox_waiting} actions={actions} />
      <main className="main">
        <Page route={route} accounts={accounts} status={status} actions={actions} />
      </main>
      {open && (
        <OpenDialog open={open} accounts={accounts} go={setRoute} actions={actions} onClose={() => setOpen(null)} />
      )}
      {dragging && <div className="drop">Drop CSV, OFX or QFX files to import them</div>}
      <Toast />
    </div>
  );
}

/** What the pages and the sidebar can open. */
interface Actions {
  find: () => void;
  add: () => void;
  load: () => void;
  newAccount: () => void;
  edit: (account: Account) => void;
}
type Go = (route: Route) => void;

function Page({
  route,
  accounts,
  status,
  actions,
}: {
  route: Route;
  accounts: Account[];
  status?: Status;
  actions: Actions;
}) {
  const { add, load, newAccount } = actions;
  switch (route.page) {
    case "inbox":
      return (
        <Inbox
          empty={status?.transactions === 0}
          hasAccounts={accounts.length > 0}
          onImport={load}
          onAccount={newAccount}
        />
      );
    case "transactions":
      return <Transactions title="Transactions" onAdd={add} />;
    case "bills":
      return <Bills />;
    case "reports":
      return <Reports />;
    case "history":
      return <History />;
    case "settings":
      return <Settings file={status?.file} />;
    case "account": {
      const account = accounts.find((a) => a.id === route.id);
      if (!account) return null;
      return (
        <AccountPage
          key={account.id}
          account={account}
          onEdit={() => actions.edit(account)}
          onAdd={add}
          onImport={load}
        />
      );
    }
  }
}

// ---------- the sidebar ----------

interface SidebarProps {
  route: Route;
  go: Go;
  accounts: Account[];
  waiting?: number;
  actions: Actions;
}
function Sidebar({ route, go, accounts, waiting, actions }: SidebarProps) {
  return (
    <aside className="side">
      <div className="brand">
        <img src={icon} alt="" />
        Cilantro
      </div>
      <nav className="nav">
        {PAGES.map(([page, label]) => (
          <button key={page} aria-current={route.page === page ? "page" : undefined} onClick={() => go({ page })}>
            {label}
            {page === "inbox" && !!waiting && <span className="count">{waiting.toLocaleString("en-CA")}</span>}
          </button>
        ))}
      </nav>
      <div className="accts">
        {GROUPS.map(([label, kinds]) => {
          const list = accounts.filter((a) => kinds.includes(a.kind) && !a.closed);
          return list.length > 0 && <AccountGroup key={label} label={label} list={list} route={route} go={go} />;
        })}
      </div>
      <button className="btn quiet foot" onClick={actions.newAccount}>
        Add an account
      </button>
      <button className="btn quiet foot" onClick={actions.find}>
        Find anything
        <span className="grow" />
        <kbd>Ctrl K</kbd>
      </button>
    </aside>
  );
}

function AccountGroup({ label, list, route, go }: { label: string; list: Account[]; route: Route; go: Go }) {
  // No total when a foreign account has no exchange rate.
  const known = list.every((a) => a.to_cad !== null);
  const total = list.reduce((n, a) => n + a.balance * a.to_cad!, 0);
  const isHere = (a: Account) => route.page === "account" && route.id === a.id;
  return (
    <section>
      <h3>
        {label}
        {known && <span>{money(total, "CAD", false)}</span>}
      </h3>
      {list.map((a) => (
        <button
          key={a.id}
          className="acct"
          title={a.name}
          aria-current={isHere(a) ? "page" : undefined}
          onClick={() => go({ page: "account", id: a.id })}
        >
          <span className="cut">{a.name}</span>
          <span>{money(a.balance, a.currency, false)}</span>
        </button>
      ))}
    </section>
  );
}

// ---------- over the page ----------

interface OpenDialogProps {
  open: NonNullable<Open>;
  accounts: Account[];
  go: Go;
  actions: Actions;
  onClose: () => void;
}
function OpenDialog({ open, accounts, go, actions, onClose }: OpenDialogProps) {
  const toAccount = (id: number) => go({ page: "account", id });
  const toInbox = () => go({ page: "inbox" });
  switch (open.what) {
    case "palette":
      return (
        <Picker
          placeholder="Go to a page, account or action"
          options={everything(accounts, go, actions)}
          onClose={onClose}
        />
      );
    case "account":
      return <AccountDialog account={open.account} onClose={onClose} onSaved={toAccount} onDeleted={toInbox} />;
    case "add":
      return <TransactionDialog account={open.account} onClose={onClose} />;
    case "import":
      return (
        <ImportDialog
          paths={open.paths}
          account={open.account}
          onClose={onClose}
          onDone={(id) => (id ? toAccount(id) : toInbox())}
          onNewAccount={actions.newAccount}
        />
      );
  }
}

/** Everything Ctrl K can find. */
const everything = (accounts: Account[], go: Go, actions: Actions): Option[] => [
  ...PAGES.map(([page, label], i) => ({ key: page, label, note: String(i + 1), run: () => go({ page }) })),
  ...accounts.map((a) => ({
    key: `a${a.id}`,
    label: a.name,
    note: money(a.balance, a.currency),
    run: () => go({ page: "account", id: a.id }),
  })),
  { key: "add", label: "Add a transaction", note: "A", run: actions.add },
  { key: "import", label: "Import a bank file", note: "I", run: actions.load },
  { key: "new", label: "Add an account", run: actions.newAccount },
  { key: "undo", label: "Undo the last change", note: "Ctrl Z", run: () => void undoLast() },
];

function Toast() {
  const toast = useToast();
  if (!toast) return null;
  const { text, bad, undo } = toast;
  return (
    <div className={bad ? "toast bad" : "toast"} role={bad ? "alert" : "status"}>
      <span>{text}</span>
      {undo && <button onClick={() => void write("undo", { change_id: undo })}>Undo</button>}
    </div>
  );
}

window.addEventListener("unhandledrejection", (e) => notify(String(e.reason), { bad: true }));
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queries}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
