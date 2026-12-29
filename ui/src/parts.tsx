import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { type Account, type Category, type Tx, money, useAccounts, useCategories, write } from "./api";

export function Amount({ n, currency }: { n: number; currency?: string }) {
  return (
    <span className={n > 0 ? "in" : undefined}>
      {n > 0 ? "+" : ""}
      {money(n, currency)}
    </span>
  );
}

/** Keys only fire when no dialog is open and nothing is being typed. */
export function useKeys(map: Record<string, (e: KeyboardEvent) => void>) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector("dialog[open], :popover-open")) return;
      const el = e.target as HTMLElement;
      if (el.closest("input:not([type=checkbox]), select, textarea")) return;
      // Let a focused button keep its own Enter and Space.
      if ((e.key === "Enter" || e.key === " ") && el.closest("button:not([role=option])")) return;
      const f = ref.current[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (f) {
        e.preventDefault();
        f(e);
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}

export function Dialog({
  title,
  children,
  footer,
  onClose,
  className,
}: {
  title?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    // showModal focuses the first field, which isn't always the one to start with.
    d.querySelector<HTMLElement>("[data-focus]")?.focus();
  }, []);
  return (
    <dialog
      ref={ref}
      className={className}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {title && (
        <header>
          <h1>{title}</h1>
        </header>
      )}
      {children}
      {footer && <footer>{footer}</footer>}
    </dialog>
  );
}

/** A dialog that is one form. Submitting closes it only if the save worked. */
export function FormDialog({
  title,
  action,
  children,
  onSave,
  onClose,
  extra,
  className,
}: {
  className?: string;
  title: string;
  action: string;
  children: ReactNode;
  extra?: ReactNode;
  onSave: () => Promise<unknown>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title={title} onClose={onClose} className={className}>
      <form
        style={{ display: "contents" }}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          const ok = await onSave();
          setBusy(false);
          if (ok) onClose();
        }}
      >
        <div className="in-body">{children}</div>
        <footer>
          {extra}
          <span className="grow" />
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn go" disabled={busy}>
            {action}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

export function Field({
  label,
  hint,
  wide,
  children,
}: {
  label: string;
  hint?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <label className={wide ? "field wide" : "field"}>
      {label}
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}

/** Empty string when blank so inputs stay controlled. NaN never reaches the core. */
export const num = (s: string) => (s.trim() === "" ? undefined : Number(s.replace(/[$,\s]/g, "")));

export interface Option {
  key: string;
  label: string;
  note?: string;
  run: () => void;
}

export function Picker({
  placeholder,
  options,
  onClose,
}: {
  placeholder: string;
  options: Option[];
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const shown = useMemo(() => {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const first = words[0] ?? "";
    return options
      .filter((o) => words.every((w) => `${o.label} ${o.note ?? ""}`.toLowerCase().includes(w)))
      .map((o, i) => ({ o, i, score: o.label.toLowerCase().startsWith(first) ? 0 : 1 }))
      .sort((a, b) => a.score - b.score || a.i - b.i)
      .map((x) => x.o);
  }, [text, options]);
  useEffect(() => {
    list.current?.children[at]?.scrollIntoView({ block: "nearest" });
  }, [at]);
  const choose = (o?: Option) => {
    if (o) {
      onClose();
      o.run();
    }
  };
  return (
    <Dialog onClose={onClose} className="pick">
      <input
        autoFocus
        placeholder={placeholder}
        aria-label={placeholder}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setAt(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "j")) {
            e.preventDefault();
            setAt((n) => Math.min(n + 1, shown.length - 1));
          }
          if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "k")) {
            e.preventDefault();
            setAt((n) => Math.max(n - 1, 0));
          }
          if (e.key === "Enter") {
            e.preventDefault();
            choose(shown[at]);
          }
        }}
      />
      <ul ref={list} role="listbox">
        {shown.map((o, i) => (
          <li key={o.key} role="option" aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => choose(o)}>
            <span className="cut">{o.label}</span>
            {o.note && <small>{o.note}</small>}
          </li>
        ))}
        {!shown.length && <li className="dim">Nothing matches "{text}"</li>}
      </ul>
    </Dialog>
  );
}

/** Files whole transactions under a category, or moves them to another of your accounts. */
export function FilePicker({
  txs,
  onClose,
  onDone,
}: {
  txs: Pick<Tx, "id" | "amount" | "account_id">[];
  onClose: () => void;
  onDone?: () => void;
}) {
  const categories = useCategories();
  const accounts = useAccounts();
  const income = txs.every((t) => t.amount > 0);
  const options = useMemo(() => {
    const cats = categories
      .filter((c) => c.parent_id)
      .sort(
        (a, b) => Number(b.kind === "income") * (income ? 1 : -1) - Number(a.kind === "income") * (income ? 1 : -1),
      );
    const file = (c: Category): Option => ({
      key: `c${c.id}`,
      label: c.name,
      note: c.group ?? undefined,
      run: () =>
        void write("categorize", { transaction_ids: txs.map((t) => t.id), category_id: c.id }).then(
          (r) => r && onDone?.(),
        ),
    });
    const move = (a: Account): Option => ({
      key: `a${a.id}`,
      label: income ? `From ${a.name}` : `To ${a.name}`,
      note: a.kind === "loan" ? "Loan payment" : "Between accounts",
      run: () =>
        void write("transaction_move", { transaction_ids: txs.map((t) => t.id), account_id: a.id }).then(
          (r) => r && onDone?.(),
        ),
    });
    return [
      ...cats.map(file),
      ...accounts.filter((a) => !a.closed && !txs.some((t) => t.account_id === a.id)).map(move),
    ];
  }, [categories, accounts, txs, income, onDone]);
  return <Picker placeholder="Category or account" options={options} onClose={onClose} />;
}

export function CategorySelect({
  value,
  onChange,
  blank,
}: {
  value: number | "";
  onChange: (id: number | "") => void;
  blank?: string;
}) {
  const categories = useCategories();
  return (
    <select value={value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : "")}>
      {blank && <option value="">{blank}</option>}
      {categories
        .filter((c) => !c.parent_id)
        .map((g) => (
          <optgroup key={g.id} label={g.name}>
            {categories
              .filter((c) => c.parent_id === g.id)
              .map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
          </optgroup>
        ))}
    </select>
  );
}

export function AccountSelect({
  value,
  onChange,
  blank,
  only,
}: {
  value: number | "";
  onChange: (id: number | "") => void;
  blank?: string;
  only?: (a: Account) => boolean;
}) {
  const accounts = useAccounts().filter((a) => !a.closed && (!only || only(a)));
  return (
    <select value={value} required={!blank} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : "")}>
      <option value="">{blank ?? "Choose an account"}</option>
      {accounts.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </select>
  );
}
