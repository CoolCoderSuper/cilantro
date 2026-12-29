// What agents can change. Each one looks up names, then runs the same code as the app.
import { z } from "zod";
import { AccountSave, accountDelete, accountSave, fxSet } from "../accounts.ts";
import { BillSave, billDelete, billMatch, billSave, notABill } from "../bills.ts";
import { categoryDelete, categorySave } from "../categories.ts";
import { RuleSave, inboxAccept, ruleDelete, ruleSave, suggestionSet } from "../categorize.ts";
import type { Db } from "../db.ts";
import { importCommit } from "../import.ts";
import * as invest from "../invest.ts";
import { LoanSave, loanSave, transactionMove } from "../loans.ts";
import { PriceRefresh, priceRefresh, priceSet } from "../prices.ts";
import { type DashboardSet, ReportSave, dashboardSet, reportCheck, reportDelete, reportSave } from "../reports.ts";
import * as txs from "../transactions.ts";
import { type In, args, date, exists, id, opt } from "../util.ts";
import { find, groupMembers, maybe, optRef, ref } from "./names.ts";
import { type FileArgs, findReport, importTarget } from "./reads.ts";

const ids = () => z.array(id()).min(1);
const movedTo = () => optRef("Another account, for money moved to or from it. Not with category.");

// ---------- accounts and categories ----------

export const AccountArgs = AccountSave.omit({ id: true }).extend({
  account: optRef("The account to edit. Leave out to add a new one."),
  name: opt(z.string(), "Its name, or its new name."),
});
export const saveAccount = (db: Db, { account, ...a }: In<typeof AccountArgs>) =>
  accountSave(db, { ...a, id: maybe(db, "account", account) });

export const CategoryArgs = args({
  category: optRef("The category or group to edit. Leave out to add a new one."),
  name: opt(z.string(), "Its name, or its new name."),
  group: optRef("Group to put it in. Leave out to add a group."),
  kind: opt(z.enum(["expense", "income"]), "Needed for a new group. Categories follow their group."),
});
export const saveCategory = (db: Db, { category, group, ...a }: In<typeof CategoryArgs>) =>
  categorySave(db, { ...a, id: maybe(db, "category", category), parent_id: maybe(db, "category", group) });

export const SettingsArgs = args({
  share_prices: opt(z.boolean(), "Whether to get share prices from Yahoo Finance."),
  exchange_rates: opt(
    z.array(args({ currency: z.string().describe("Such as USD."), cad: z.number().positive() })),
    "What one unit of a foreign currency is worth in Canadian dollars.",
  ),
});
export function saveSettings(db: Db, a: In<typeof SettingsArgs>) {
  const done = (a.exchange_rates ?? []).map((r) => fxSet(db, r).summary);
  if (a.share_prices != null) done.push(priceSet(db, { on: a.share_prices }).summary);
  if (!done.length) throw new Error("give share_prices or exchange_rates");
  return { summary: done.join(". ") };
}

export function refreshPrices(db: Db, a: In<typeof PriceRefresh>, got: Parameters<typeof priceRefresh>[2]) {
  const { summary, prices } = priceRefresh(db, a, got);
  const found = prices.filter((p) => p.price !== null);
  return {
    summary,
    prices: found.map(({ symbol, currency, price, at }) => ({ symbol, currency, price, at })),
    not_on_yahoo: prices.filter((p) => p.price === null).map((p) => p.symbol),
  };
}

// ---------- filing ----------

export const FileItems = args({
  items: z
    .array(
      args({
        group: opt(z.string(), "A group from inbox_list, to file everything in it. Use this or transactions."),
        transactions: opt(ids(), "Transaction ids."),
        category: optRef("Leave out category and moved_to to accept the suggestion already there."),
        moved_to: movedTo(),
        unsure: opt(
          z.string(),
          "Why you're not sure, in one short sentence the user will see. Leaves it in the inbox with your category as a suggestion.",
        ),
      }),
    )
    .min(1),
});
/** Files many things as one change. */
export function file(db: Db, a: In<typeof FileItems>) {
  const seen = new Set<number>();
  // Works out every group first, before filing anything can change what's in them.
  const items = a.items.map((item) => {
    if ((item.group == null) === (item.transactions == null))
      throw new Error("each item needs a group or transactions");
    if (item.category != null && item.moved_to != null) throw new Error("give category or moved_to, not both");
    if (item.unsure != null && item.category == null) throw new Error("an unsure item needs a category to suggest");
    const transaction_ids = item.transactions ?? groupMembers(db, item.group!);
    if (item.category == null && item.moved_to == null) needsSuggestions(db, transaction_ids, item.group);
    for (const t of transaction_ids) {
      if (seen.has(t)) throw new Error(`transaction ${t} is in more than one item`);
      seen.add(t);
    }
    return {
      transaction_ids,
      category_id: maybe(db, "category", item.category),
      account_id: maybe(db, "account", item.moved_to),
      unsure: item.unsure,
    };
  });
  // Filing changes the suggestions on what's left, so accept the ones the agent saw first and add new ones last.
  const accepted = items.filter((x) => !x.category_id && !x.account_id);
  const unsure = items.filter((x) => x.unsure != null);
  const sure = items.filter((x) => !accepted.includes(x) && !unsure.includes(x));
  const done: { summary: string }[] = [];
  if (accepted.length) done.push(inboxAccept(db, { transaction_ids: accepted.flatMap((x) => x.transaction_ids) }));
  for (const { transaction_ids, category_id, account_id } of sure) {
    if (category_id) done.push(txs.categorize(db, { transaction_ids, category_id }));
    else done.push(transactionMove(db, { transaction_ids, account_id: account_id! }));
  }
  if (unsure.length) {
    const suggestions = unsure.map((x) => ({
      transaction_ids: x.transaction_ids,
      category_id: x.category_id!,
      confidence: 0.5,
      reason: x.unsure!,
    }));
    done.push(suggestionSet(db, { suggestions }));
  }
  return {
    summary: done.map((x) => x.summary).join(". "),
    still_waiting: db.value("SELECT count(*) FROM transactions WHERE reviewed = 0"),
  };
}

function needsSuggestions(db: Db, ids: number[], group?: string | null) {
  const without = ids.find(
    (t) => !db.value("SELECT suggested_category_id FROM transactions WHERE id = ? AND reviewed = 0", t),
  );
  if (without)
    throw new Error(
      `${group ? `group ${group}` : `transaction ${without}`} has no suggestion to accept, so give it a category or moved_to`,
    );
}

// ---------- transactions ----------

export const AddArgs = txs.TransactionAdd.omit({ account_id: true, category_id: true }).extend({
  account: ref(),
  category: optRef("Filed from past choices if left out."),
});
export const add = (db: Db, { account, category, ...a }: In<typeof AddArgs>) =>
  txs.transactionAdd(db, {
    ...a,
    account_id: find(db, "account", account),
    category_id: maybe(db, "category", category),
  });

export const EditArgs = args({
  transaction: id(),
  date: opt(date()),
  amount: opt(z.number()),
  payee: opt(z.string()),
  rename_merchant: opt(z.boolean(), "Use the new payee for everything from this merchant, past and future."),
  memo: opt(z.string()),
  category: optRef(),
  parts: opt(
    z.array(
      args({
        amount: z.number().describe("Dollars, with the same sign as the transaction."),
        category: optRef(),
        moved_to: movedTo(),
        memo: opt(z.string()),
      }),
    ),
    "Splits it across categories or accounts, replacing any earlier split. Has to add up exactly.",
  ),
  bill: optRef('The bill this pays. "none" unlinks it.'),
});
export function edit(db: Db, { transaction, category, parts, bill, ...a }: In<typeof EditArgs>) {
  if (parts && category != null) throw new Error("give category or parts, not both");
  const edited = txs.transactionUpdate(db, {
    ...a,
    id: transaction,
    category_id: maybe(db, "category", category),
  });
  const done: { summary: string }[] = [];
  if (parts) {
    const split = txs.transactionSplit(db, {
      transaction_id: transaction,
      parts: parts.map(({ category, moved_to, ...p }) => ({
        ...p,
        category_id: maybe(db, "category", category),
        to_account_id: maybe(db, "account", moved_to),
      })),
    });
    done.push(split);
  }
  if (bill != null) {
    const none = String(bill).trim().toLowerCase() === "none";
    const paid = billMatch(db, { transaction_id: transaction, bill_id: none ? null : find(db, "bill", bill) });
    done.push(paid);
  }
  return { summary: [edited, ...done].map((x) => x.summary).join(". ") };
}

export const LinkArgs = args({ transactions: ids().length(2).describe("The two sides, in either order.") });
export const linkTransfer = (db: Db, a: In<typeof LinkArgs>) =>
  txs.transferLink(db, { transaction_ids: a.transactions });

export const UnlinkArgs = args({ transaction: id().describe("Either side.") });
/** Undoes either way of moving money: two linked transactions, or one filed into an investment. */
export function unlinkTransfer(db: Db, { transaction }: In<typeof UnlinkArgs>) {
  exists(db, "transactions", transaction);
  // Money an investment already has stays there, and only the bank's side goes back to the inbox.
  const matched = db.get(
    `SELECT s.to_account_id AS account, s.transaction_id AS bank FROM splits s JOIN accounts a ON a.id = s.to_account_id
       WHERE s.transaction_id = $id AND a.kind IN ('investment', 'asset')
     UNION ALL SELECT d.account_id, b.id FROM transactions t JOIN transactions d ON d.transfer_id = t.transfer_id
       JOIN accounts a ON a.id = d.account_id AND a.kind IN ('investment', 'asset')
       JOIN transactions b ON b.transfer_id = t.transfer_id AND b.id <> d.id WHERE t.id = $id LIMIT 1`,
    { id: transaction },
  );
  return matched
    ? invest.depositUnmatch(db, { account_id: matched.account, transaction_id: matched.bank })
    : txs.transferUnlink(db, { transaction_id: transaction });
}

// ---------- rules and bills ----------

export const RuleArgs = RuleSave.omit({ id: true, account_id: true, category_id: true, to_account_id: true }).extend({
  rule: opt(id(), "Id of the rule to replace. Leave out to add a new one."),
  account: optRef("Only match this account."),
  category: optRef(),
  moved_to: optRef("Another account, for money moved to it. For a loan, interest and principal are split."),
});
export const saveRule = (db: Db, { rule, account, category, moved_to, ...a }: In<typeof RuleArgs>) =>
  ruleSave(db, {
    ...a,
    id: rule,
    account_id: maybe(db, "account", account),
    category_id: maybe(db, "category", category),
    to_account_id: maybe(db, "account", moved_to),
  });

export const BillArgs = BillSave.omit({ id: true, merchant_id: true, account_id: true }).extend({
  bill: optRef("The bill to edit. Leave out to add a new one."),
  name: opt(z.string(), "Its name, or its new name."),
  merchant: optRef("Links past and future payments from this merchant."),
  account: optRef(),
});
export const saveBill = (db: Db, { bill, merchant, account, ...a }: In<typeof BillArgs>) =>
  billSave(db, {
    ...a,
    id: maybe(db, "bill", bill),
    merchant_id: maybe(db, "merchant", merchant),
    account_id: maybe(db, "account", account),
  });

export const NotBillArgs = args({ merchant: ref() });
export const neverBill = (db: Db, a: In<typeof NotBillArgs>) =>
  notABill(db, { merchant_id: find(db, "merchant", a.merchant) });

// ---------- importing, investments and loans ----------

export const commit = (db: Db, a: In<typeof FileArgs>) => importCommit(db, importTarget(db, a));

export const DepositArgs = invest.DepositAdd.omit({ account_id: true, from_account_id: true }).extend({
  account: ref(),
  from_account: optRef("Account the money came from. Adds the other side of the transfer there."),
});
export const addDeposit = (db: Db, { account, from_account, ...a }: In<typeof DepositArgs>) =>
  invest.depositAdd(db, {
    ...a,
    account_id: find(db, "account", account),
    from_account_id: maybe(db, "account", from_account),
  });

export const MatchArgs = args({
  account: ref(),
  matches: z
    .array(
      args({
        transaction: id().describe("The bank transaction."),
        deposit: opt(
          id(),
          "A deposit already in the investment that is this same money, so it isn't counted twice. deposit_candidates lists them as same_as.",
        ),
      }),
    )
    .min(1),
  always: opt(z.boolean(), "Also send future transactions from the same payees here."),
});
export const matchDeposits = (db: Db, a: In<typeof MatchArgs>) =>
  invest.depositMatch(db, {
    account_id: find(db, "account", a.account),
    matches: a.matches.map((m) => ({ transaction_id: m.transaction, deposit_id: m.deposit })),
    always: a.always,
  });

export const FormulaArgs = invest.FormulaSave.omit({ account_id: true }).extend({ account: ref() });
export const saveFormula = (db: Db, { account, ...a }: In<typeof FormulaArgs>) =>
  invest.formulaSave(db, { ...a, account_id: find(db, "account", account) });

export const StatementArgs = args({
  account: ref(),
  date: date().describe("Date on the statement."),
  value: z.number().describe("What it says the account is worth."),
});
export const saveStatement = (db: Db, { account, ...a }: In<typeof StatementArgs>) =>
  invest.valuationSet(db, { ...a, account_id: find(db, "account", account) });

export const LoanArgs = LoanSave.omit({ account_id: true, interest_category_id: true }).extend({
  account: ref().describe("A loan account. Its opening balance should be what you owe, as a negative number."),
  interest_category: optRef("Defaults to Mortgage interest, or Interest paid for a revolving loan."),
});
export const saveLoan = (db: Db, { account, interest_category, ...a }: In<typeof LoanArgs>) =>
  loanSave(db, {
    ...a,
    account_id: find(db, "account", account),
    interest_category_id: maybe(db, "category", interest_category),
  });

// ---------- reports ----------

export const ReportArgs = ReportSave.omit({ id: true }).extend({
  report: optRef("The saved report to replace. Leave out to add a new one."),
});
const report = (db: Db, { report, ...a }: In<typeof ReportArgs>) => ({ ...a, id: maybe(db, "report", report) });
export const checkReport = (db: Db, a: In<typeof ReportArgs>) => reportCheck(db, report(db, a));
export const saveReport = (db: Db, a: In<typeof ReportArgs>) => reportSave(db, report(db, a));

export const DashboardArgs = args({
  reports: z.array(ref()).describe("Every report that should be on it, first to last. Others come off."),
});
export const setDashboard = (db: Db, a: In<typeof DashboardArgs>) =>
  dashboardSet(db, { reports: a.reports.map((r) => findReport(db, r)) as In<typeof DashboardSet>["reports"] });

// ---------- deleting ----------

export const DeleteArgs = args({
  what: z.enum(["transaction", "account", "category", "rule", "bill", "report", "formula", "statement"]),
  which: z
    .array(ref())
    .min(1)
    .describe("Ids for transactions and rules, and names for the rest. A formula or statement goes by its account."),
  move_to: optRef("For a category in use: the category its transactions and rules go to."),
  date: opt(
    date(),
    "The statement's date, or the start date of one formula version. Without it, all of the formula goes.",
  ),
});
export function remove(db: Db, a: In<typeof DeleteArgs>) {
  const number = (given: string | number) => {
    if (!/^\d+$/.test(String(given))) throw new Error(`a ${a.what} needs its id, not "${given}"`);
    return Number(given);
  };
  if (a.what === "transaction") return txs.transactionDelete(db, { transaction_ids: a.which.map(number) });
  const one = (given: string | number): { summary: string } => {
    switch (a.what) {
      case "account":
        return accountDelete(db, { id: find(db, "account", given) });
      case "category":
        return categoryDelete(db, { id: find(db, "category", given), move_to: maybe(db, "category", a.move_to) });
      case "rule":
        return ruleDelete(db, { id: number(given) });
      case "bill":
        return billDelete(db, { id: find(db, "bill", given) });
      case "report":
        return reportDelete(db, { id: find(db, "report", given) });
      case "formula":
        return invest.formulaDelete(db, { account_id: find(db, "account", given), effective_from: a.date });
      default:
        return removeStatement(db, find(db, "account", given), a.date);
    }
  };
  return { summary: a.which.map((x) => one(x).summary).join(". ") };
}
function removeStatement(db: Db, account_id: number, on: string | null | undefined) {
  if (!on) throw new Error("say which statement with date");
  if (!db.value("SELECT 1 FROM valuations WHERE account_id = ? AND date = ?", account_id, on))
    throw new Error(`there is no statement for ${on}`);
  return invest.valuationSet(db, { account_id, date: on });
}
