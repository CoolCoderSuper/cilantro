// Lets agents say "Groceries" or "Chequing" where the app uses ids.
import { z } from "zod";
import type { Db } from "../db.ts";
import { exists, opt } from "../util.ts";

/** The table each kind of thing is in, and the tool that lists them. */
const PLACES = {
  account: ["accounts", "status"],
  category: ["categories", "category_list"],
  merchant: ["merchants", "transaction_search"],
  bill: ["bills", "bill_list"],
  report: ["saved_reports", "report_list"],
} as const;
export type Named = keyof typeof PLACES;

/** An argument that takes a name. An id works too, for when two things share a name. */
export const ref = () => z.union([z.string(), z.number().int()]);
export const optRef = (about?: string) => opt(ref(), about);
type Ref = string | number;

export function find(db: Db, what: Named, given: Ref): number {
  const [table, list] = PLACES[what];
  if (typeof given === "number") {
    exists(db, table, given);
    return given;
  }
  const text = given.trim();
  const all = db.all(`SELECT id, name FROM ${table}`) as { id: number; name: string }[];
  const same = all.filter((x) => plain(x.name) === plain(text));
  if (same.length === 1) return same[0].id;
  if (same.length)
    throw new Error(`more than one ${what} is called ${text}. Use its id instead: ${same.map((x) => x.id).join(", ")}`);
  if (/^\d+$/.test(text)) return find(db, what, Number(text));
  const close = closest(
    text,
    all.map((x) => x.name),
  );
  const help = close.length ? `Did you mean ${close.join(", or ")}?` : `Call ${list} to see them`;
  throw new Error(`there is no ${what} called "${text}". ${help}`);
}
export const maybe = (db: Db, what: Named, given: Ref | null | undefined) =>
  given == null ? null : find(db, what, given);

const plain = (s: string) => s.trim().toLowerCase();

/** Up to three names that look like what was typed. */
export function closest(text: string, names: string[]): string[] {
  const pairs = (s: string) => new Set([...plain(s)].slice(1).map((c, i) => plain(s)[i] + c));
  const wanted = pairs(text);
  const likeness = (name: string) => {
    if (plain(name).includes(plain(text)) || plain(text).includes(plain(name))) return 1;
    const has = pairs(name);
    return (2 * [...wanted].filter((p) => has.has(p)).length) / (wanted.size + has.size || 1);
  };
  return names
    .map((name) => ({ name, score: text.trim() ? likeness(name) : 0 }))
    .filter((x) => x.score >= 0.4)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map((x) => x.name);
}

// ---------- groups in the inbox ----------

/** What inbox_list calls a group: one merchant's money going one way. */
export const groupKey = (merchant: number | null, amount: number) => `${merchant ?? 0}-${amount < 0 ? "out" : "in"}`;

/** Everything in the group that's still waiting. */
export function groupMembers(db: Db, key: string): number[] {
  const [, merchant, way] = /^(\d+)-(in|out)$/.exec(key.trim()) ?? [];
  if (!way) throw new Error(`"${key}" isn't a group. Use one from inbox_list, such as 12-out`);
  const ids = db.all(
    "SELECT id FROM transactions WHERE reviewed = 0 AND COALESCE(merchant_id, 0) = ? AND (amount < 0) = ?",
    Number(merchant),
    way === "out",
  );
  if (!ids.length) throw new Error(`nothing in group ${key} is waiting any more. Call inbox_list again`);
  return ids.map((r) => r.id);
}
