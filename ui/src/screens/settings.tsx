// Settings: your agent, categories, share prices, exchange rates and rules.
import { type FocusEvent, useEffect, useRef, useState } from "react";
import { type Category, notify, useAccounts, useCategories, useRead, write } from "../api";
import { AccountSelect, CategorySelect, Field, FormDialog, num } from "../parts";

interface Rule {
  id: number;
  contains: string;
  account_id: number | null;
  account: string | null;
  amount_min: number | null;
  amount_max: number | null;
  category_id: number | null;
  category: string | null;
  to_account_id: number | null;
  to_account: string | null;
  payee: string | null;
  priority: number;
}
interface Learned {
  merchant_id: number;
  merchant: string;
  money_in: boolean;
  category_id: number;
  category: string;
  automatic: boolean;
  contains: string | null;
}
type Draft = Partial<Rule>;

function RuleDialog({ r, onClose }: { r?: Draft; onClose: () => void }) {
  const [contains, setContains] = useState(r?.contains ?? "");
  const [category, setCategory] = useState<number | "">(r?.category_id ?? "");
  const [to, setTo] = useState<number | "">(r?.to_account_id ?? "");
  const [account, setAccount] = useState<number | "">(r?.account_id ?? "");
  const [min, setMin] = useState(r?.amount_min?.toString() ?? "");
  const [max, setMax] = useState(r?.amount_max?.toString() ?? "");
  const [payee, setPayee] = useState(r?.payee ?? "");
  const [apply, setApply] = useState(true);
  const save = () =>
    write("rule_save", {
      id: r?.id,
      contains,
      category_id: category || undefined,
      to_account_id: to || undefined,
      account_id: account || undefined,
      amount_min: num(min),
      amount_max: num(max),
      payee: payee || undefined,
      priority: r?.priority,
      apply_now: apply,
    });
  return (
    <FormDialog
      title={r?.id ? "Edit rule" : "New rule"}
      action="Save rule"
      onClose={onClose}
      onSave={save}
      extra={
        r?.id && (
          <button
            type="button"
            className="btn bad"
            onClick={async () => {
              if (await write("rule_delete", { id: r.id })) onClose();
            }}
          >
            Delete
          </button>
        )
      }
    >
      <div className="form">
        <Field wide label="When the bank text contains">
          <input autoFocus required value={contains} onChange={(e) => setContains(e.target.value)} />
        </Field>
        <Field label="File it under">
          <CategorySelect
            value={category}
            onChange={(c) => {
              setCategory(c);
              if (c) setTo("");
            }}
            blank="No category"
          />
        </Field>
        <Field label="Or move it to an account">
          <AccountSelect
            value={to}
            onChange={(a) => {
              setTo(a);
              if (a) setCategory("");
            }}
            blank="No account"
          />
        </Field>
        <Field label="Only in">
          <AccountSelect value={account} onChange={setAccount} blank="Any account" />
        </Field>
        <Field label="Rename the payee to">
          <input value={payee} onChange={(e) => setPayee(e.target.value)} placeholder="Keep the name" />
        </Field>
        <Field label="Amount at least">
          <input inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} placeholder="Any" />
        </Field>
        <Field label="Amount at most">
          <input inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} placeholder="Any" />
        </Field>
        <label className="check wide">
          <input type="checkbox" checked={apply} onChange={(e) => setApply(e.target.checked)} />
          Also file what's waiting in the inbox
        </label>
      </div>
    </FormDialog>
  );
}

// ---------- categories ----------

const left = (e: FocusEvent) => !e.currentTarget.contains(e.relatedTarget);

/** The empty box at the end of a group. Enter adds one and waits for the next. */
function AddCategory({ group, focus }: { group: Category; focus: boolean }) {
  const [name, setName] = useState("");
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) box.current?.focus();
  }, [focus]);
  const save = async () => {
    const text = name.trim();
    if (!text) return;
    setName("");
    if (!(await write("category_save", { name: text, parent_id: group.id }))) setName((now) => now || text);
  };
  return (
    <input
      ref={box}
      className="add"
      placeholder="Add"
      aria-label={`Add a category to ${group.name}`}
      value={name}
      onChange={(e) => setName(e.target.value)}
      onBlur={() => void save()}
      onKeyDown={(e) => {
        if (e.key === "Enter") void save();
        if (e.key === "Escape") setName("");
      }}
    />
  );
}

/** Renames in place. Under the name you can move it to another group or delete it. */
function EditCategory({
  c,
  all,
  onDone,
  onDelete,
}: {
  c: Category;
  all: Category[];
  onDone: () => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(c.name);
  const busy = useRef(false);
  const full = all.some((x) => x.parent_id === c.id);
  const save = async (parent = c.parent_id) => {
    if (busy.current) return;
    const text = name.trim() || c.name;
    if (text === c.name && parent === c.parent_id) return onDone();
    busy.current = true;
    const ok = await write("category_save", { id: c.id, name: text, parent_id: parent ?? undefined });
    busy.current = false;
    if (ok) onDone();
  };
  return (
    <form
      className="rename"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onBlur={(e) => {
        if (left(e)) void save();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          busy.current = true;
          onDone();
        }
      }}
    >
      <input
        autoFocus
        className={c.parent_id ? undefined : "strong"}
        aria-label={`Rename ${c.name}`}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onFocus={(e) => e.target.select()}
      />
      <div className="under-name">
        {c.parent_id && (
          <select aria-label="Group" value={c.parent_id} onChange={(e) => void save(Number(e.target.value))}>
            {all
              .filter((g) => !g.parent_id)
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
          </select>
        )}
        <button
          type="button"
          className="btn bad small"
          disabled={full}
          title={full ? "Move or delete the categories inside it first" : undefined}
          onClick={onDelete}
        >
          Delete
        </button>
      </div>
    </form>
  );
}

function MoveDialog({ c, onClose }: { c: Category; onClose: () => void }) {
  const [to, setTo] = useState<number | "">("");
  return (
    <FormDialog
      title={`Delete ${c.name}?`}
      action="Move and delete"
      onClose={onClose}
      onSave={() => write("category_delete", { id: c.id, move_to: to || undefined })}
    >
      <Field label="Move what's in it to">
        <CategorySelect value={to} onChange={setTo} blank="Choose a category" />
      </Field>
    </FormDialog>
  );
}

function Categories() {
  const all = useCategories();
  const [edit, setEdit] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [fresh, setFresh] = useState<number | null>(null);
  const [moving, setMoving] = useState<Category | null>(null);
  const [name, setName] = useState(""),
    [kind, setKind] = useState("expense");
  const busy = useRef(false);
  const addGroup = async () => {
    if (busy.current) return;
    if (!name.trim()) return setAdding(false);
    busy.current = true;
    const r = await write("category_save", { name, kind });
    busy.current = false;
    if (r) {
      setAdding(false);
      setName("");
      setKind("expense");
      setFresh(r.id);
    }
  };
  const remove = async (c: Category) => {
    setEdit(null);
    // Rules and loans can use a category too, so a refusal also asks where to move things.
    if (c.used || !(await write("category_delete", { id: c.id }))) setMoving(c);
  };
  const cell = (c: Category) =>
    edit === c.id ? (
      <EditCategory
        key={c.id}
        c={c}
        all={all}
        onDone={() => setEdit((e) => (e === c.id ? null : e))}
        onDelete={() => void remove(c)}
      />
    ) : (
      <button key={c.id} className={c.parent_id ? "chip" : "chip strong"} onClick={() => setEdit(c.id)}>
        {c.name}
      </button>
    );
  return (
    <section className="section">
      <header>
        <h2>Categories</h2>
      </header>
      <div className="cats">
        {all
          .filter((g) => !g.parent_id)
          .map((g) => (
            <div key={g.id}>
              <div>{cell(g)}</div>
              <div className="chips">
                {all.filter((c) => c.parent_id === g.id).map(cell)}
                <AddCategory group={g} focus={fresh === g.id} />
              </div>
            </div>
          ))}
        {adding && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void addGroup();
            }}
            onBlur={(e) => {
              if (left(e)) void addGroup();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setName("");
                setAdding(false);
              }
            }}
          >
            <div>
              <input
                autoFocus
                className="strong"
                placeholder="Group name"
                aria-label="Group name"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="chips">
              <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                <option value="expense">Spending</option>
                <option value="income">Income</option>
              </select>
              <button className="btn go small">Add</button>
            </div>
          </form>
        )}
      </div>
      {!adding && (
        <button className="btn" style={{ marginTop: 12 }} onClick={() => setAdding(true)}>
          New group
        </button>
      )}
      {moving && <MoveDialog c={moving} onClose={() => setMoving(null)} />}
    </section>
  );
}

// ---------- the page ----------

export const Settings = ({ file }: { file?: string }) => (
  <>
    <header className="head">
      <h1>Settings</h1>
    </header>
    <div className="body">
      <Agent />
      <Categories />
      <Prices />
      <Rates />
      <Rules />
      <section className="section">
        <header>
          <h2>Your data</h2>
        </header>
        <p>
          <code>{file}</code>
        </p>
      </section>
    </div>
  </>
);

function Agent() {
  const copy = async () => {
    await navigator.clipboard.writeText(await window.cilantro.agentPrompt());
    notify("Copied. Paste it to your agent.");
  };
  return (
    <section className="section" style={{ paddingTop: 0 }}>
      <header style={{ paddingBottom: 0 }}>
        <h2>Connect your agent</h2>
        <button className="btn" onClick={() => void copy()}>
          Copy prompt
        </button>
      </header>
    </section>
  );
}

function Prices() {
  const prices = useRead<{ on: boolean }>("price_list").data;
  if (!prices) return null;
  return (
    <section className="section">
      <header style={{ paddingBottom: 4 }}>
        <h2>Share prices</h2>
      </header>
      <label className="check">
        <input
          type="checkbox"
          checked={prices.on}
          onChange={(e) => void write("price_set", { on: e.target.checked })}
        />
        Get prices from Yahoo Finance
      </label>
      <p className="hint">Yahoo sees which shares you look up, but not how many you own.</p>
    </section>
  );
}

/** One for each foreign currency an account uses. */
function Rates() {
  const foreign = useAccounts().filter((a) => a.currency !== "CAD");
  const rates = [...new Map(foreign.map((a) => [a.currency, a.to_cad]))];
  if (!rates.length) return null;
  const save = (currency: string, old: number | null, text: string) => {
    const cad = num(text);
    if (cad && cad !== old) void write("fx_set", { currency, cad });
  };
  return (
    <section className="section">
      <header>
        <h2>Exchange rates</h2>
      </header>
      {rates.map(([code, rate]) => (
        <label key={code} className="check">
          1 {code} is{" "}
          <input
            key={rate}
            style={{ width: 90 }}
            inputMode="decimal"
            defaultValue={rate ?? ""}
            onBlur={(e) => save(code, rate, e.target.value)}
          />{" "}
          CAD
        </label>
      ))}
    </section>
  );
}

function Rules() {
  const { data } = useRead<{ rules: Rule[]; learned: Learned[] }>("rule_list");
  const [draft, setDraft] = useState<Draft | null>(null);
  return (
    <>
      <section className="section">
        <header>
          <h2>Rules</h2>
          <button className="btn" onClick={() => setDraft({})}>
            New rule
          </button>
        </header>
        {data && !data.rules.length && !data.learned.length && (
          <p className="dim prose">
            None yet. Once you've filed a shop the same way three times, Cilantro does it for you and lists it here.
          </p>
        )}
        <table>
          <tbody>
            {data?.rules.map((r) => (
              <RuleRow key={r.id} r={r} onEdit={() => setDraft(r)} />
            ))}
            {data?.learned.map((l) => (
              <LearnedRow
                key={`${l.merchant_id}${l.money_in}`}
                l={l}
                onEdit={() => setDraft({ contains: l.contains ?? "", category_id: l.category_id })}
              />
            ))}
          </tbody>
        </table>
      </section>
      {draft && <RuleDialog r={draft} onClose={() => setDraft(null)} />}
    </>
  );
}

const RuleRow = ({ r, onEdit }: { r: Rule; onEdit: () => void }) => (
  <tr>
    <td>
      "{r.contains}"{r.account && <span className="dim"> in {r.account}</span>}
    </td>
    <td>{r.category ?? (r.to_account ? `To ${r.to_account}` : r.payee)}</td>
    <td>
      <span className="tag on">Your rule</span>
    </td>
    <td className="num tight">
      <button className="btn quiet small" onClick={onEdit}>
        Edit
      </button>
    </td>
  </tr>
);

/** What Cilantro picked up from how you file things. */
const LearnedRow = ({ l, onEdit }: { l: Learned; onEdit: () => void }) => (
  <tr>
    <td>
      {l.merchant}
      {l.money_in && <span className="dim"> money in</span>}
    </td>
    <td>{l.category}</td>
    <td>
      {l.automatic ? (
        <span className="tag on">Automatic</span>
      ) : (
        <span className="tag" title="It files by itself once you've picked the same category three times">
          Suggests it
        </span>
      )}
    </td>
    <td className="num tight">
      <button className="btn quiet small" onClick={onEdit}>
        Change
      </button>
    </td>
  </tr>
);
