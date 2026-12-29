import { QueryClient, useQuery } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import type { Bridge } from "../../src/preload";

declare global {
  interface Window {
    cilantro: Bridge;
  }
}

export type Kind = "chequing" | "savings" | "credit" | "cash" | "investment" | "loan" | "asset";
export interface Account {
  id: number;
  name: string;
  kind: Kind;
  institution: string | null;
  currency: string;
  balance: number;
  opening_balance: number;
  opening_date: string;
  closed: boolean;
  transactions: number;
  last_transaction: string | null;
  has_formula: boolean;
  has_loan: boolean;
  to_cad: number | null;
}
export interface Category {
  id: number;
  name: string;
  kind: "expense" | "income";
  parent_id: number | null;
  group: string | null;
  used: number;
}
export interface Split {
  amount: number;
  category_id: number | null;
  category: string | null;
  to_account_id: number | null;
  to_account: string | null;
  memo: string | null;
}
export interface Tx {
  id: number;
  date: string;
  amount: number;
  payee: string;
  description: string;
  account_id: number;
  account: string;
  reviewed: boolean;
  splits: Split[];
  memo?: string;
  source?: string;
  bill?: string;
  bill_id?: number;
  merchant_id?: number;
  transfer_id?: number;
  transfer_account?: string;
  suggested?: string;
  suggested_category_id?: number;
  suggestion_confidence?: number;
  suggestion_reason?: string;
}
export interface Group {
  merchant: string;
  merchant_id: number | null;
  never_bill: boolean;
  count: number;
  sum: number;
  suggested_category_id: number | null;
  suggested: string | null;
  confidence: number | null;
  reason: string | null;
  transaction_ids: number[];
  transactions: Tx[];
}
export interface Bill {
  id: number;
  name: string;
  kind: "bill" | "subscription" | "income";
  amount: number;
  cadence: string;
  next_due: string;
  days_until: number;
  state: "late" | "due_soon" | "upcoming" | "ended";
  account: string | null;
  account_id: number | null;
  last_paid: string | null;
  last_amount: number | null;
  amount_changed: boolean;
}
export interface Candidate {
  merchant_id: number;
  name: string;
  kind: "bill" | "income";
  cadence: string;
  amount: number;
  amount_varies: boolean;
  times_seen: number;
  last_date: string;
  next_due: string;
  account_id: number;
}
export interface Change {
  id: number;
  at: string;
  actor: string;
  command: string;
  summary: string;
  undoes: number | null;
  undone_by: number | null;
  rows: number;
}

export const queries = new QueryClient({
  // The database is on this machine, so a refetch is cheaper than showing something stale.
  defaultOptions: { queries: { retry: false, staleTime: 0, refetchOnWindowFocus: false, networkMode: "always" } },
});

export async function run<T = Record<string, unknown>>(name: string, args: object = {}): Promise<T> {
  const r = await window.cilantro.run(name, args);
  if ("error" in r) throw r.error;
  return r.ok as T;
}

export function useRead<T>(name: string, args: object = {}, enabled = true) {
  return useQuery<T>({
    queryKey: [name, args],
    queryFn: () => run<T>(name, args),
    enabled,
    placeholderData: (old) => old,
  });
}
export const useAccounts = () => useRead<{ accounts: Account[] }>("account_list").data?.accounts ?? [];
export function useCurrency() {
  const accounts = useAccounts();
  return (id: number) => accounts.find((a) => a.id === id)?.currency ?? "CAD";
}
export const useCategories = () => useRead<{ categories: Category[] }>("category_list").data?.categories ?? [];

// ---------- toast ----------

interface Toast {
  id: number;
  text: string;
  undo?: number;
  bad?: boolean;
}
let toast: Toast | null = null;
let timer = 0;
const listeners = new Set<() => void>();
const setToast = (t: Toast | null) => {
  toast = t;
  listeners.forEach((l) => l());
};
export const useToast = () =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => toast,
  );
export function notify(text: string, extra: Partial<Toast> = {}) {
  clearTimeout(timer);
  setToast({ id: Date.now(), text, ...extra });
  timer = window.setTimeout(() => setToast(null), extra.bad ? 9000 : 6000);
}

/** Runs a change, refreshes every view, and offers undo. Resolves to null when it was refused. */
export async function write<T = { id: number }>(
  name: string,
  args: object = {},
): Promise<(T & { summary: string; change_id?: number }) | null> {
  try {
    const r = await run<T & { summary: string; change_id?: number }>(name, args);
    notify(r.summary, { undo: name === "undo" ? undefined : r.change_id });
    await queries.invalidateQueries();
    return r;
  } catch (e) {
    notify(sentence(String(e)), { bad: true });
    return null;
  }
}
export const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? "" : ".");

export async function undoLast() {
  const { changes } = await run<{ changes: Change[] }>("history_list", { limit: 50 });
  // Skip undos and what they reversed, so pressing it again keeps walking back.
  const last = changes.find((c) => c.command !== "undo" && !c.undone_by);
  if (last) await write("undo", { change_id: last.id });
  else notify("There's nothing to undo.");
}

// ---------- formatting ----------

const formats = new Map<string, Intl.NumberFormat>();
export function money(n: number, currency = "CAD", cents = true) {
  const key = currency + cents;
  if (!formats.has(key))
    formats.set(
      key,
      new Intl.NumberFormat("en-CA", {
        style: "currency",
        currency,
        maximumFractionDigits: cents ? 2 : 0,
        minimumFractionDigits: cents ? 2 : 0,
      }),
    );
  return formats.get(key)!.format(n).replace("-", "\u2212");
}
export const iso = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const local = (s: string) => new Date(s.length === 7 ? `${s}-01T00:00` : s.length === 10 ? `${s}T00:00` : s);
const thisYear = new Date().getFullYear();
export function day(s: string) {
  const d = local(s);
  return d.toLocaleDateString("en-CA", {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === thisYear ? undefined : "numeric",
  });
}
export const month = (s: string) =>
  local(s).toLocaleDateString("en-CA", { month: "short", year: "2-digit" }).replace(" ", " \u2019");
export const plural = (n: number, noun: string) => `${n.toLocaleString("en-CA")} ${noun}${n === 1 ? "" : "s"}`;
