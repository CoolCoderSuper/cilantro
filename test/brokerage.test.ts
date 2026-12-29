import assert from "node:assert/strict";
import { test } from "node:test";
import { Unavailable, guesses, readChart } from "../src/prices.ts";
import { today } from "../src/util.ts";
import { open } from "./helpers.ts";

const HOLDINGS = (
  o: { plan?: string; number?: string; day?: string; cad?: number; price?: number } = {},
) => `\uFEFFPortfolio report for ${o.plan ?? "TFSA"} account # ${o.number ?? "55500011"} as of Mon Mar ${o.day ?? "30"} 2026 21:20:14 GMT-0500 (Eastern Standard Time)

Cash Details
Currency,Account Type,Cash,Balance after trades
CAD,CASH,${o.cad ?? 100},${o.cad ?? 100}
USD,CASH,10.5,10.5
Total(in CAD),,115,115
Total(in USD),,80,80


Holding Details
Symbol,Security Description,Quantity,Average cost, ,Current price, ,Total cost, ,Market Value, ,Unrealized gain/loss $, ,Unrealized gain/loss %,Asset Class,Sector,Settlement Currency,Portfolio %
MAPL:CA,MAPLE FUND,10,40,,${o.price ?? 45},,400,,${(o.price ?? 45) * 10},,50,,12.5,Equity,Equity Funds,CAD,70
YANK:US,YANKEE CORP, CLASS A,2,42.25,,50,,84.5,,140,,21.7,,18.34,Equity,Tech,USD,20


Exchange Rate: 1 CAD = 0.7143USD  1 USD = 1.4000CAD`;
const ACTIVITY = (
  rows: string,
) => `\uFEFFTransaction Type=ALL,Product Type=All,Symbol=,From=2026-01-01,To=2026-03-30,,,,,
Transaction Date,Settlement Date,Activity Description,Description,Symbol,Quantity,Price,Price Currency,Total Amount,Total Currency
----------------,---------------,--------------------,-----------,------,--------,-----,--------------,------------,--------------
${rows}`;
const YEAR = `2026-03-20,2026-03-20,Non resident tax,YANKEE,YANK,2,0,,-0.75,USD
2026-03-20,2026-03-20,Dividend,YANKEE,YANK,2,0,,5,USD
2026-03-10,2026-03-11,Buy,MAPLE FUND,MAPL,5,40,CAD,-200,CAD
2026-03-10,2026-03-11,Buy,MAPLE FUND,MAPL,5,40,CAD,-200,CAD
2026-03-05,2026-03-05,Foreign Exchange,BUY USD @ 1.4000 (AUTO FX),,0,0,,-127.05,CAD
2026-03-05,2026-03-05,Foreign Exchange,BUY USD @ 1.4000 (AUTO FX),,0,0,,90.75,USD
2026-03-04,2026-03-05,Buy,YANKEE CORP, CLASS A,YANK,2,42.25,USD,-84.5,USD
2026-03-03,2026-03-03,Contribution,TFSA CONTRIBUTION,,0,0,,127.05,CAD
2026-03-02,2026-03-02,Contribution,TFSA CONTRIBUTION,,0,0,,250,CAD
2026-03-02,2026-03-02,Contribution,TFSA CONTRIBUTION,,0,0,,250,CAD`;

test("BMO's holdings and transactions fill in an investment account", (t) => {
  const c = open(t),
    chq = c.account("Chequing", "chequing"),
    tfsa = c.account("My TFSA", "investment"),
    other = c.account("FHSA", "investment");
  const send = (account_id: number, content: string, how = "import_commit") => c.run(how, { account_id, content }),
    get = () => c.run("investment_get", { account_id: tfsa });
  c.load(
    chq,
    "2026-03-01,[TF]5550001177 RTCT01,-250.00\n2026-03-02,[TF]5550001177 RTCT02,-250.00\n2026-03-02,LCBO,-250.00\n2026-03-03,[TF]9990001177 RTCT03,-127.05",
  );
  const holdings = HOLDINGS(),
    activity = ACTIVITY(YEAR),
    start = c.snapshot();
  assert.deepEqual(
    [
      c.run("import_identify", { content: holdings }),
      c.run("import_identify", { content: activity }).account_id,
      c.run("import_identify", { content: "Date,Description,Amount\n2026-01-01,X,1" }).kind,
    ],
    [{ kind: "holdings", account_id: tfsa }, tfsa, "bank"],
  );
  const seen = send(tfsa, holdings, "import_preview");
  assert.deepEqual([seen.date, seen.value, seen.holdings.length], ["2026-03-30", 704.7, 4]);
  assert.equal(c.snapshot(), start, "a preview saves nothing");
  const first = send(tfsa, holdings);
  assert.deepEqual([c.balance(tfsa), get().holdings.incomplete], [704.7, true], "what was put in isn't known yet");
  const ask = send(tfsa, activity, "import_preview"),
    done = send(tfsa, activity);
  assert.deepEqual([ask.deposits, ask.put_in, ask.trades, ask.bank_matches, ask.warnings], [3, 627.05, 7, 2, []]);
  assert.deepEqual(
    [done.deposits, done.trades, done.bank_matches],
    [3, 7, 2],
    "only the transfers naming this account's number",
  );
  const g = get();
  assert.deepEqual([g.value, g.deposited, g.growth, g.holdings.incomplete], [704.7, 627.05, 77.65, false]);
  assert.deepEqual(
    g.holdings.rows.map((h: any) => [h.symbol, h.name, h.quantity, h.value, h.gain]),
    [
      ["MAPL", "MAPLE FUND", 10, 450, 50],
      ["YANK", "YANKEE CORP, CLASS A", 2, 140, 21.7],
      ["CAD", "Cash", 100, 100, null],
      ["USD", "Cash", 10.5, 14.7, null],
    ],
  );
  assert.deepEqual(
    g.deposits.map((d: any) => [d.amount, d.account]),
    [
      [250, "Chequing"],
      [250, "Chequing"],
      [127.05, null],
    ],
  );
  assert.equal(g.trades.find((x: any) => x.symbol === "YANK" && x.kind === "Buy").name, "YANKEE CORP, CLASS A");
  assert.deepEqual([c.run("status").inbox_waiting, c.earned()], [2, 0]);
  // The same files again add nothing, and an overlapping one adds only what's new.
  const settled = c.snapshot();
  assert.deepEqual([send(tfsa, activity).already_there, send(tfsa, activity, "import_preview").deposits], [10, 0]);
  assert.equal(c.snapshot(), settled);
  assert.equal(send(tfsa, ACTIVITY(`2026-03-31,2026-03-31,Withdrawal,WITHDRAWAL,,0,0,,-50,CAD\n${YEAR}`)).deposits, 1);
  assert.deepEqual([c.balance(tfsa), get().deposited], [654.7, 577.05]);
  // A bank file that arrives later links itself, even when a rule would have counted it again.
  c.run("rule_save", { contains: "5550001177", to_account_id: tfsa });
  c.load(chq, "2026-03-04,[TF]5550001177 RTCT04,-127.05");
  assert.equal(get().deposited, 577.05);
  // A file for another account is refused.
  assert.match(
    c.fails("import_commit", { account_id: tfsa, content: HOLDINGS({ plan: "FHSA", number: "55500022" }) }),
    /ending in 0022/,
  );
  assert.match(c.fails("import_commit", { account_id: other, content: holdings }), /My TFSA/);
  assert.match(c.fails("import_commit", { account_id: chq, content: holdings }), /investment/);
  // Another day keeps the first, and the same day replaces itself.
  send(tfsa, HOLDINGS({ day: "31", price: 50, cad: 50 }));
  send(tfsa, HOLDINGS({ day: "31", price: 60, cad: 50 }));
  assert.deepEqual(
    [c.balance(tfsa), get().statements.map((s: any) => s.value), get().holdings.incomplete],
    [804.7, [704.7, 804.7], false],
  );
  assert.ok(first.change_id);
});

test("brokerage deposits already here aren't added again, and odd rows are pointed out", (t) => {
  const c = open(t),
    chq = c.account("Chequing", "chequing"),
    inv = c.account("TFSA", "investment");
  c.run("deposit_add", { account_id: inv, date: "2026-03-01", amount: 250 });
  c.load(chq, "2026-03-02,TO INVESTMENTS,-250.00");
  c.run("deposit_match", { account_id: inv, matches: [{ transaction_id: 2 }] });
  const before = c.snapshot(),
    r = c.run("import_commit", { account_id: inv, content: ACTIVITY(YEAR) });
  assert.deepEqual([r.deposits, c.run("investment_get", { account_id: inv }).deposited], [1, 627.05]);
  c.run("undo", { change_id: r.change_id });
  assert.equal(c.snapshot(), before);
  const odd = c.run("import_preview", {
    account_id: inv,
    content: ACTIVITY(
      "2026-03-02,2026-03-02,Transfer In,MAPLE FUND,MAPL,3,0,,120,CAD\n2026-03-02,2026-03-02,Moon phase,FULL,,0,0,,1,CAD",
    ),
  });
  assert.deepEqual([odd.deposits, odd.trades, odd.warnings.length], [0, 2, 2]);
  assert.match(
    c.fails("import_commit", {
      account_id: inv,
      content: ACTIVITY("2026-03-02,2026-03-02,Contribution,CASH,,0,0,,100,USD"),
    }),
    /holdings file first/,
  );
  assert.match(
    c.fails("import_preview", {
      account_id: inv,
      content: ACTIVITY("2026-03-02,2026-03-02,Buy,MAPLE,MAPL,x3,0,,1,CAD"),
    }),
    /couldn't read "x3"/,
  );
});

test("Yahoo's prices value what a brokerage account holds, on every day", async (t) => {
  const c = open(t),
    tfsa = c.account("My TFSA", "investment"),
    asked: string[] = [],
    get = () => c.run("investment_get", { account_id: tfsa });
  const seconds = (d: string) => Date.parse(`${d}T14:30:00Z`) / 1000,
    now = today();
  // MAPL.TO is some other company. YANK became two for one in April, so Yahoo halves what came before.
  const market: Record<string, { currency: string; days: [string, number | null][]; splits?: object }> = {
    "MAPL.TO": {
      currency: "CAD",
      days: [
        ["2026-02-27", 300],
        [now, 310],
      ],
    },
    "MAPL.V": {
      currency: "CAD",
      days: [
        ["2026-03-02", 39],
        ["2026-03-10", 40],
        ["2026-03-30", 45],
        ["2026-03-31", null],
        [now, 48],
      ],
    },
    YANK: {
      currency: "USD",
      days: [
        ["2026-02-27", 21],
        ["2026-03-04", 21.125],
        ["2026-03-30", 25],
        ["2026-04-15", 26],
        [now, 30],
      ],
      splits: { x: { date: seconds("2026-04-15"), numerator: 2, denominator: 1 } },
    },
    "USDCAD=X": {
      currency: "CAD",
      days: [
        ["2026-02-26", 1.4],
        [now, 1.5],
      ],
    },
  };
  let online = true,
    garbled = false;
  t.mock.method(globalThis, "fetch", async (url: URL) => {
    if (!online) throw new Error("offline");
    if (garbled) return new Response("<html>");
    const name = decodeURIComponent(url.pathname.split("/").at(-1)!),
      m = market[name];
    asked.push(name);
    if (!m)
      return new Response(JSON.stringify({ chart: { result: null, error: { code: "Not Found" } } }), { status: 404 });
    return new Response(
      JSON.stringify({
        chart: {
          result: [
            {
              meta: {
                currency: m.currency,
                gmtoffset: 0,
                regularMarketTime: seconds(now),
                regularMarketPrice: m.days.at(-1)![1],
              },
              timestamp: m.days.map(([d]) => seconds(d)),
              events: m.splits && { splits: m.splits },
              indicators: { quote: [{ close: m.days.map(([, n]) => n) }] },
            },
          ],
        },
      }),
    );
  });
  await c.run("price_refresh");
  assert.deepEqual(asked, [], "nothing to look up yet");
  c.run("import_commit", { account_id: tfsa, content: HOLDINGS() });
  c.run("import_commit", { account_id: tfsa, content: ACTIVITY(YEAR) });
  const before = c.snapshot(),
    changes = c.run("history_list", { limit: 100 }).changes.length;
  assert.deepEqual([c.balance(tfsa), get().holdings.quoted], [704.7, null]);
  await c.run("price_refresh");
  assert.deepEqual(
    [c.snapshot(), c.run("history_list", { limit: 100 }).changes.length],
    [before, changes],
    "prices aren't changes you made",
  );
  assert.deepEqual(asked.sort(), ["MAPL.TO", "MAPL.V", "USDCAD=X", "YANK"], "only names leave the computer");
  assert.deepEqual(
    c.run("price_list").prices.map((p: any) => [p.symbol, p.yahoo, p.price]),
    [
      ["MAPL", "MAPL.V", 48],
      ["USD/CAD", "USDCAD=X", 1.5],
      ["YANK", "YANK", 30],
    ],
  );
  const g = get(),
    on = (d: string) => g.points.find((p: any) => p.date === d)?.value;
  assert.deepEqual(
    g.holdings.rows.map((h: any) => [h.symbol, h.quantity, h.value, h.gain]),
    [
      ["MAPL", 10, 480, 80],
      ["YANK", 4, 180, 61.7],
      ["CAD", 100, 100, null],
      ["USD", 10.5, 15.75, null],
    ],
  );
  assert.deepEqual([g.value, c.balance(tfsa), g.growth, g.points.at(-1).value], [775.75, 775.75, 148.7, 775.75]);
  assert.deepEqual(
    ["2026-03-02", "2026-03-03", "2026-03-30"].map(on),
    [500, 627.05, 704.7],
    "cash, then BMO's own total on its day",
  );
  // Bought at the closing price, so nothing is gained that day.
  assert.equal(c.run("report_net_worth", { from: "2026-03-01", to: "2026-03-10" }).points.at(-1).net, 627.05);
  // A sale after the last holdings file changes what's held.
  c.run("import_commit", {
    account_id: tfsa,
    content: ACTIVITY("2026-05-01,2026-05-04,Sell,MAPLE FUND,MAPL,-5,50,CAD,250,CAD"),
  });
  assert.deepEqual(
    [
      get().value,
      ...get()
        .holdings.rows.slice(0, 2)
        .map((h: any) => [h.symbol, h.quantity, h.gain]),
    ],
    [785.75, ["MAPL", 5, 40], ["YANK", 4, 61.7]],
  );
  // Being offline is expected, but an answer that makes no sense is a fault to report.
  garbled = true;
  await assert.rejects(c.run("price_refresh"), (e) => !(e instanceof Unavailable));
  // Offline keeps the last ones, and off asks for nothing.
  online = false;
  await assert.rejects(c.run("price_refresh"), (e) => e instanceof Unavailable && /couldn't reach/.test(e.message));
  c.run("price_set", { on: false });
  await assert.rejects(c.run("price_refresh"), /turned off/);
  assert.equal(get().value, 785.75);
});

test("Yahoo's names for Canadian shares", () => {
  assert.deepEqual(
    [
      guesses("REI.UN", "CAD")[0],
      guesses("BMO.PR.E", "CAD")[0],
      guesses("BRK.B", "USD")[0],
      guesses("DLR.U", "USD")[1],
      guesses("X", "EUR").length,
    ],
    ["REI-UN.TO", "BMO-PE.TO", "BRK-B", "DLR-U.TO", 0],
  );
  assert.equal(readChart({ chart: { result: null } }), null);
});
