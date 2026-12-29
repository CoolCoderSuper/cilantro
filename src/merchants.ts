// Turning bank descriptions into merchants.
import type { Db } from "./db.ts";
import { BRANDS, CITIES, CODES, INCOME_KEYWORDS, KEYWORDS, PREFIXES, PROVINCES, SUFFIXES } from "./words.ts";

/** Takes off what the bank wraps around the shop: tags such as [PR], dates, exchange rates and towns. */
export function unwrap(raw: string): string {
  let s = raw.toUpperCase().trim();
  const tag = /^\[([A-Z]{2})\]\s*/.exec(s),
    kind = /^(DEBIT CARD PURCHASE|RETURNED MERCHANDISE), /.exec(s);
  s = s.slice((tag ?? kind)?.[0].length ?? 0);
  const dated =
    /^(?:ONLINE PURCHASE|ONLINE REFUND|RECURRING PYMNT|RECURRING REF|INT'L POS PUR) ?\d{1,2}[A-Z]{3}\d{4},? ?(.+)$/.exec(
      s,
    );
  if (dated) {
    // Drop the exchange rate, then the province or country.
    s = dated[1]
      .trim()
      .replace(/,? \d+\.\d+X[\d.]+$/, "")
      .replace(/ (?:[A-Z]{2}|SWE|IRL|GBR|USA|LND)$/, "");
  }
  return tag || kind || dated ? s.split(/,(?: |$)/)[0] : s;
}

/** The shop's name without branch numbers, towns or payment services. */
function shopWords(s: string, card: boolean): string {
  // Prefixes can stack, as in "[PR]SQ *COFFEE".
  for (;;) {
    const p = PREFIXES.find(
      (p) => s.startsWith(p) && (!/\p{L}$/u.test(p) || /^[^\p{L}\p{N}]/u.test(s.slice(p.length))),
    );
    const rest = p && s.slice(p.length).replace(/^[ \-:*]+/, "");
    if (!rest) break;
    s = rest;
  }
  const suffix = SUFFIXES.find((x) => s.endsWith(x));
  if (suffix) s = s.slice(0, -suffix.length);
  const words: string[] = [];
  for (const w of s.split(/[ *_]+/).filter(Boolean)) {
    const digits = w.replace(/\D/g, "").length;
    // A store or reference number usually marks the end of the name.
    if (w.startsWith("#") || digits >= 3 || (digits > 0 && w.length >= 6 && digits * 3 >= w.length)) {
      if (words.length) break;
      continue;
    }
    words.push(w);
  }
  while (words.length > 1) {
    const [before, last] = words.slice(-2);
    const province = PROVINCES.includes(last) && !(last === "CANADA" && words.length === 2);
    if (!province && !(CITIES.includes(last) && before !== "OF")) break;
    words.pop();
  }
  // Card terminals cut the text short, which can leave the start of a store number.
  while (words.length > 1 && (!/[1-9\p{L}]/u.test(words.at(-1)!) || (card && /^\d+$/.test(words.at(-1)!)))) words.pop();
  return words.join(" ") || s;
}

/** Everything the bank text says about who was paid. `text` is the part a rule can look for. */
function shop(raw: string): { key: string; name: string; text: string } {
  const plain = (key: string, name = title(key), text = key) => ({ key, name, text });
  // Account transfers carry a new reference every time, so go by the other account.
  const moved = /^(?:\[TF\]|WEALTH TRANSFER, )(\d*(\d{4})) /i.exec(raw);
  if (moved) return plain(`TRANSFER ${moved[2]}`, undefined, moved[1]);
  const person = /^\[CW\]INTERAC ETRNSFR (?:SENT|RECVD),? +(\D.*?),?(?: \d{8}[A-Z0-9]*)?$/i
    .exec(raw)?.[1]
    .toUpperCase();
  if (person) return plain(person);
  // The rest of these is an address, a branch or an exchange rate.
  const cash = /^(ABM DEPOSIT|ABM WITHDRAWAL|DEPOSIT AT|US \$ CASH PURCHASE|US \$ CASH SALE|INTERAC E-TRANSFER FEE), /i
    .exec(raw)?.[1]
    .toUpperCase();
  if (cash) return plain(cash);
  const s = unwrap(raw).replace(/^DIRECT DEPOSIT, /, "");
  // Some terminals send 15 characters and others send more, so shops are told apart by the first 15.
  const card = /^(\[PR\]|DEBIT CARD PURCHASE, (?!ONLINE PURCHASE|RECURRING PYMNT|INT'L POS PUR))/i.test(raw);
  const text = shopWords(card ? s.slice(0, 15).trim() : s, card),
    known = BRANDS.find(([brand]) => brand.test(shopWords(s, false)) || brand.test(s));
  if (known) return plain(known[1].toUpperCase().replace(/'/g, ""), known[1], text);
  return plain(text.replace(/['?]/g, ""), title(shopWords(s, card)), text);
}
export const merchantKey = (raw: string) => shop(raw).key;

/** An e-transfer the bank gave no name for. It could be to anyone. */
export const nameless = (raw: string) => /^INTERAC E-TRANSFER (SENT|RECEIVED)$/i.test(raw.trim());

/** Text a rule can look for to catch this payee again, or null when nothing in the description is steady enough. */
export function ruleText(raw: string): string | null {
  const { text } = shop(raw);
  return text.length > 3 && !nameless(raw) && (raw.toUpperCase().includes(text) || unwrap(raw).includes(text))
    ? text
    : null;
}

/** Leaves codes such as LCBO, KFC and A&W alone. */
const title = (key: string) =>
  key
    .split(" ")
    .map((w) =>
      w.includes("&") || !/[AEIOUY]/.test(w) || w.split("/").some((p) => CODES.includes(p))
        ? w
        : w.charAt(0) + w.slice(1).toLowerCase(),
    )
    .join(" ");

export function merchantFor(db: Db, raw: string): { id: number; name: string } {
  const { key, name } = shop(raw);
  const found = db.get("SELECT id, name FROM merchants WHERE key = ?", key);
  if (found) return found as { id: number; name: string };
  return { id: db.insert("INSERT INTO merchants(key, name) VALUES(?, ?)", key, name), name };
}

/** The bank itself says these repeat. */
export const RECURRING = /RECURRING (PYMNT|PAYMENT)/i;

export function keyword(raw: string, outflow: boolean): { category: string; word: string } | null {
  // UBER *EATS and UBER EATS are the same place.
  const up = `${unwrap(raw).replace(/\*/g, " ").trim().split(/\s+/).join(" ")} ${shop(raw).name.toUpperCase()} `;
  const hit = (w: string) => {
    for (let i = up.indexOf(w); i >= 0; i = up.indexOf(w, i + 1))
      if (i === 0 || !/[A-Z0-9]/.test(up[i - 1])) return true;
    return false;
  };
  // Longest hit wins, so COSTCO GAS beats COSTCO and UBER EATS beats UBER.
  let best: { category: string; word: string } | null = null;
  for (const [category, words] of outflow ? KEYWORDS : INCOME_KEYWORDS) {
    for (const word of words) if (word.length > (best?.word.length ?? 0) && hit(word)) best = { category, word };
  }
  return best ?? (outflow && RECURRING.test(raw) ? { category: "Subscriptions", word: "a recurring payment" } : null);
}
