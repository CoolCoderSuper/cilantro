// Reading bank files: CSV in whatever shape the bank uses, and OFX/QFX.
import { readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { type BrokerFile, brokerCommit, brokerFile, brokerPreview, brokerAccount } from "./broker.ts";
import { processNew } from "./categorize.ts";
import { records } from "./csv.ts";
import type { Db } from "./db.ts";
import { insertTx } from "./ledger.ts";
import {
  type In,
  MONTHS,
  args,
  cents,
  count,
  dayOf,
  dollars,
  exists,
  id,
  nameOf,
  opt,
  realDate,
  tidy,
} from "./util.ts";

const col = () => z.number().int().min(0);
const CsvMapping = args({
  date: col().describe("Column number of the date, counting from 0."),
  description: z.array(col()).describe("Columns joined together to make the description."),
  amount: opt(col(), "Column with a signed amount. Use this, or debit and credit."),
  debit: opt(col(), "Column with money going out."),
  credit: opt(col(), "Column with money coming in."),
  date_format: z.string().describe("Such as %Y-%m-%d or %m/%d/%Y."),
  flip_sign: opt(z.boolean(), "Swap money in and money out. Some card files list purchases as positive."),
});
type Mapping = In<typeof CsvMapping>;
export const ImportFile = args({
  account_id: id(),
  path: opt(z.string(), "Full path to a CSV, OFX or QFX file. Give this or content."),
  content: opt(z.string(), "The file's text, if there is no path."),
  mapping: opt(CsvMapping, "Only needed when the automatic guess is wrong."),
});

interface Row {
  date: string;
  amount: number;
  text: string;
  external?: string;
}
interface Parsed {
  rows: Row[];
  skipped: string[];
  mapping: Mapping | null;
  header: string[] | null;
}

function read(a: In<typeof ImportFile>): string {
  if (a.content != null) return a.content;
  if (!a.path) throw new Error("give a path or the file's content");
  let bytes: Buffer;
  try {
    if (statSync(a.path).size > 50_000_000)
      throw new Error("that file is over 50 MB, which is too big for a bank export");
    bytes = readFileSync(a.path);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("that file")) throw e;
    throw new Error(`can't read ${a.path}`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return bytes.toString("latin1");
  } // some banks still don't write UTF-8
}

/** Cents, or null when the text isn't an amount. */
export function money(text: string): number | null {
  const s = text.trim().toUpperCase();
  if (/[A-Z]/.test(s.replace(/(CR|DR|CAD|USD)$/, ""))) return null;
  const digits = s.replace(/[^\d.+-]/g, "").replace(/-$/, "");
  if (!/\d/.test(digits) || !Number.isFinite(Number(digits))) return null;
  const negative = /^\(.*\)$/.test(s) || s.endsWith("-") || s.endsWith("DR");
  return cents(negative ? -Math.abs(Number(digits)) : Number(digits));
}

const FORMATS = [
  "%Y-%m-%d",
  "%Y/%m/%d",
  "%Y%m%d",
  "%m/%d/%Y",
  "%d/%m/%Y",
  "%m-%d-%Y",
  "%d-%m-%Y",
  "%d-%b-%Y",
  "%d %b %Y",
  "%b %d, %Y",
  "%b. %d, %Y",
  "%m/%d/%y",
];
const compiled = new Map<string, { re: RegExp; keys: string[] }>();
export function parseDate(text: string, format: string): string | null {
  let f = compiled.get(format);
  if (!f) {
    const keys = [...format.matchAll(/%([a-zA-Z])/g)].map((m) => m[1]);
    const digits = format === "%Y%m%d" ? "(\\d{2})" : "(\\d{1,2})";
    const re = new RegExp(
      `^${format
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replace(/%[bB]/g, "([A-Za-z]{3,9})")
        .replace(/%Y/g, "(\\d{4})")
        .replace(/%y/g, "(\\d{2})")
        .replace(/%[md]/g, digits)}$`,
    );
    compiled.set(format, (f = { re, keys }));
  }
  const s = text.trim();
  // Some exports add a time after the date.
  const m = f.re.exec(s) ?? f.re.exec(s.split(/T(?=\d)| (?=\d{1,2}:)/)[0].trim());
  if (!m) return null;
  let y = 0,
    mo = 0,
    d = 0;
  f.keys.forEach((k, i) => {
    const v = m[i + 1];
    if (k === "Y") y = Number(v);
    else if (k === "y") y = 2000 + Number(v);
    else if (k === "m") mo = Number(v);
    else if (k === "d") d = Number(v);
    else mo = MONTHS.indexOf(v.slice(0, 3).toLowerCase()) + 1;
  });
  const out = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return y >= 1980 && y < 2100 && realDate(out) ? out : null;
}

const has = (cell: string | undefined, words: string[]) => {
  const c = (cell ?? "").toLowerCase();
  return words.some((w) => c.includes(w));
};

/** Finds the header by its words, or falls back to what the values look like. */
function guess(recs: string[][]): { mapping: Mapping; header: number } {
  const header = recs
    .slice(0, 15)
    .findIndex(
      (r) =>
        r.some((c) => c.length < 30 && has(c, ["date"])) &&
        r.some((c) => c.length < 40 && has(c, ["amount", "debit", "credit", "withdraw", "deposit", "cad$", "montant"])),
    );
  const head = recs[header] ?? [],
    body = recs.slice(header + 1, header + 201);
  const cols = [...Array(Math.max(0, ...body.map((r) => r.length))).keys()];
  const filled = (i: number) => body.map((r) => r[i] ?? "").filter(Boolean);

  // Prefer the format that fits the most rows. Ties go to the earlier, less ambiguous one.
  let best = { score: 0, col: -1, format: "" };
  for (const i of cols) {
    const bonus = has(head[i], ["post", "transaction date"]) ? 1 : 0,
      cells = filled(i);
    for (const format of FORMATS) {
      const n = cells.filter((c) => parseDate(c, format)).length,
        score = n * 2 + bonus;
      if (n && score > best.score) best = { score, col: i, format };
    }
  }
  if (best.col < 0) throw new Error("couldn't find a date column in this file");
  const m: Mapping = {
    date: best.col,
    description: [],
    amount: null,
    debit: null,
    credit: null,
    date_format: best.format,
    flip_sign: false,
  };
  if (header >= 0) {
    const find = (words: string[]) => {
      const i = head.findIndex((h, i) => i !== m.date && has(h, words) && !has(h, ["balance", "solde", "type"]));
      return i < 0 ? null : i;
    };
    m.debit = find(["debit", "withdraw", "money out", "retrait"]);
    m.credit = find(["credit", "deposit", "money in", "dépôt"]);
    if (m.debit === null || m.credit === null || m.debit === m.credit) {
      m.debit = m.credit = null;
      m.amount = find(["cad$"]) ?? find(["amount", "montant", "value"]);
    }
    m.description = head.flatMap((h, i) =>
      has(h, ["description", "payee", "merchant", "details", "name", "memo"]) && !has(h, ["account"]) ? [i] : [],
    );
  } else {
    const nums = cols.filter((i) => i !== m.date && filled(i).length > 0 && filled(i).every((c) => money(c) !== null));
    // Never filled in on the same row means one is money out and the other money in.
    const apart = (a: number, b: number) => body.every((r) => !(money(r[a] ?? "") && money(r[b] ?? "")));
    if (nums.length > 1 && apart(nums[0], nums[1])) [m.debit, m.credit] = nums;
    else m.amount = nums[0] ?? null;
  }
  if (m.amount == null && m.debit == null) throw new Error("couldn't find an amount column in this file");
  if (!m.description.length) {
    const letters = (i: number) =>
      filled(i)
        .join("")
        .replace(/[^\p{L}]/gu, "").length;
    m.description = cols
      .filter((i) => ![m.date, m.amount, m.debit, m.credit].includes(i))
      .sort((a, b) => letters(b) - letters(a))
      .slice(0, 1);
  }
  return { mapping: m, header };
}

export function parseCsv(text: string, given?: Mapping | null): Parsed {
  const recs = records(text);
  if (!recs.length) throw new Error("the file is empty");
  let header = -1,
    m = given;
  // The guess can fail on a file that needed a mapping by hand, which is fine.
  try {
    const g = guess(recs);
    header = g.header;
    m ??= g.mapping;
  } catch (e) {
    if (!m) throw e;
  }
  const map = m!,
    rows: Row[] = [],
    skipped: string[] = [];
  recs.forEach((r, i) => {
    if (i <= header) return;
    const cell = (n: number | null | undefined) => (n == null ? "" : (r[n] ?? ""));
    const date = parseDate(cell(map.date), map.date_format);
    let amount = money(cell(map.amount));
    if (map.amount == null) {
      const out = money(cell(map.debit)),
        into = money(cell(map.credit));
      amount = out === null && into === null ? null : Math.abs(into ?? 0) - Math.abs(out ?? 0);
    }
    if (!date || amount === null) {
      if (skipped.length < 5) skipped.push(`Line ${i + 1}: ${r.join(", ").slice(0, 120)}`);
      return;
    }
    rows.push({
      date,
      amount: map.flip_sign ? -amount : amount,
      text: map.description.map(cell).filter(Boolean).join(" "),
    });
  });
  return { rows, skipped, mapping: map, header: recs[header] ?? null };
}

/** BMO lines its text up in columns: the shop or the kind of transfer first, then the town or the person from character 30.
 *  Commas keep them apart once the extra spaces are gone. */
function columns(text: string) {
  if (/^\[(PR|CW)\]/.test(text) && text[28] === " " && text[29]?.trim())
    text = `${text.slice(0, 29).trim()}, ${text.slice(29).replace(/ {2,}(?=\d{8})/, ", ")}`;
  return text.replace(/^(\[O[PR]\][A-Z ]+\d{1,2}[A-Z]{3}\d{4})(?=\S)/, "$1, ");
}

export function parseOfx(text: string): Parsed {
  // OFX 1 has no closing tags, so read each value up to the next tag or line end.
  const whole = (block: string, tag: string) =>
    (new RegExp(`<${tag}>([^<\\r\\n]*)`).exec(block)?.[1] ?? "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&");
  const field = (block: string, tag: string) => whole(block, tag).trim();
  const p: Parsed = { rows: [], skipped: [], mapping: null, header: null };
  const blocks = text
    .split("<STMTTRN>")
    .slice(1)
    .map((chunk) => chunk.split("</STMTTRN>")[0]);
  // OFX names stop at 32 characters. Some banks carry on in the memo mid-word, which shows when only full names have one.
  const noted = blocks.filter((b) => field(b, "MEMO")),
    overflows = noted.length > 0 && noted.every((b) => whole(b, "NAME").length === 32);
  for (const block of blocks) {
    const date = parseDate(field(block, "DTPOSTED").slice(0, 8), "%Y%m%d"),
      amount = money(field(block, "TRNAMT").replace(",", "."));
    if (!date || amount === null) {
      p.skipped.push(tidy(block).slice(0, 120));
      continue;
    }
    const name = field(block, "NAME"),
      memo = field(block, "MEMO");
    // Banks often repeat a cut-off copy of the name in the memo.
    p.rows.push({
      date,
      amount,
      text: tidy(
        memo.startsWith(name)
          ? memo
          : overflows
            ? columns(whole(block, "NAME") + whole(block, "MEMO"))
            : name.includes(memo)
              ? name
              : `${name} ${memo}`,
      ),
      external: field(block, "FITID") || undefined,
    });
  }
  return p;
}

function parse(a: In<typeof ImportFile>, text = read(a)): Parsed {
  const p = /<OFX>|<STMTTRN>/.test(text) ? parseOfx(text) : parseCsv(text, a.mapping);
  if (!p.rows.length) throw new Error("no transactions found in this file");
  return p;
}

/** Marks rows already in the account. With no bank id, identical rows are counted, so two real
 *  $5.00 coffees on one day survive while importing the same file twice adds nothing. */
function duplicates(db: Db, account: number, rows: Row[]): boolean[] {
  const left = new Map<string, number>(),
    ids = new Set<string>();
  return rows.map((r) => {
    if (r.external) {
      if (
        ids.has(r.external) ||
        db.value("SELECT 1 FROM transactions WHERE account_id = ? AND external_id = ?", account, r.external)
      )
        return true;
      ids.add(r.external);
    }
    const text = tidy(r.text) || "(no description)",
      key = `${r.date}|${r.amount}|${text}`;
    // A row that already has a different bank id is a different transaction.
    const n =
      left.get(key) ??
      db.value(
        "SELECT count(*) FROM transactions WHERE account_id = ? AND date = ? AND amount = ? AND raw = ? AND (external_id IS NULL OR ?)",
        account,
        r.date,
        r.amount,
        text,
        !r.external,
      );
    left.set(key, n - 1);
    return n > 0;
  });
}

export const ImportIdentify = args({ path: opt(z.string()), content: opt(z.string()) });
export function importIdentify(
  db: Db,
  a: In<typeof ImportIdentify>,
): { kind: BrokerFile["kind"] | "bank"; account_id: number | null } {
  const file = brokerFile(read({ ...a, account_id: 0 }), a.path);
  return file ? { kind: file.kind, account_id: brokerAccount(db, file) } : { kind: "bank", account_id: null };
}

export function importPreview(db: Db, a: In<typeof ImportFile>): Record<string, any> {
  exists(db, "accounts", a.account_id);
  const text = read(a),
    file = brokerFile(text, a.path);
  if (file) return brokerPreview(db, a.account_id, file);
  const { rows, ...p } = parse(a, text),
    dupes = duplicates(db, a.account_id, rows),
    warnings: string[] = [];
  const kind = db.value("SELECT kind FROM accounts WHERE id = ?", a.account_id);
  if (
    p.mapping &&
    !p.mapping.flip_sign &&
    kind === "credit" &&
    rows.filter((r) => r.amount < 0).length * 2 < rows.length
  ) {
    warnings.push("Most rows are money in, which is odd for a credit card. You probably want to swap in and out.");
  }
  if (/^%[md]\/%[md]/.test(p.mapping?.date_format ?? "") && rows.every((r) => dayOf(r.date) <= 12)) {
    warnings.push("The day and month could be the other way around in this file. Check the dates below.");
  }
  const dates = rows.map((r) => r.date).sort(),
    there = dupes.filter(Boolean).length;
  const total = (f: (n: number) => number) => dollars(rows.reduce((n, r) => n + f(r.amount), 0));
  return {
    rows: rows.length,
    new: rows.length - there,
    already_there: there,
    from: dates[0],
    to: dates.at(-1),
    money_in: total((n) => Math.max(n, 0)),
    money_out: total((n) => Math.min(n, 0)),
    warnings,
    ...p,
    sample: rows
      .slice(0, 12)
      .map((r, i) => ({ date: r.date, amount: dollars(r.amount), description: r.text, already_there: dupes[i] })),
  };
}

export function importCommit(db: Db, a: In<typeof ImportFile>): Record<string, any> {
  const account = nameOf(db, "accounts", a.account_id),
    text = read(a),
    file = brokerFile(text, a.path);
  if (file) return brokerCommit(db, a.account_id, file);
  const p = parse(a, text),
    dupes = duplicates(db, a.account_id, p.rows);
  const fresh = p.rows.filter((_, i) => !dupes[i]).sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
  const ids = fresh.map((r) =>
    insertTx(db, { account_id: a.account_id, date: r.date, amount: r.amount, raw: r.text, external_id: r.external }),
  );
  const filed = processNew(db, ids);
  return {
    summary: `Imported ${count(ids.length, "transaction")} into ${account}`,
    imported: ids.length,
    already_there: p.rows.length - ids.length,
    filed_automatically: filed,
    to_review: ids.length - filed,
    skipped: p.skipped,
  };
}
