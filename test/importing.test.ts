import assert from "node:assert/strict";
import { test } from "node:test";
import { keyword, merchantKey } from "../src/merchants.ts";
import { money, parseCsv, parseDate, parseOfx } from "../src/import.ts";
import { advance } from "../src/util.ts";
import { open } from "./helpers.ts";

test("bank descriptions become merchants", () => {
  for (const [raw, want] of [
    ["POS PURCHASE TIM HORTONS #1234 HAMILTON ON", "TIM HORTONS"],
    ["TIM HORTONS #0098 TORONTO ON", "TIM HORTONS"],
    ["SQ *BALZAC'S COFFEE", "BALZACS COFFEE"],
    ["[PR]LCBO/RAO #0428", "LCBO/RAO"],
    ["AMZN MKTP CA*2K3LL91Z0", "AMAZON"],
    ["AMAZON.CA*RT4HQ TORONTO ON", "AMAZON"],
    ["AMAZON PRIME MEMBER", "AMAZON PRIME MEMBER"],
    ["AIR CANADA", "AIR CANADA"],
    ["BELL CANADA", "BELL CANADA"],
    ["UBER *EATS TORONTO ON", "UBER EATS"],
    ["CITY OF HAMILTON", "CITY OF HAMILTON"],
    ["ENBRIDGE GAS INC BILL PYMT", "ENBRIDGE GAS INC"],
    ["NETFLIX.COM 866-716-0414 ON", "NETFLIX.COM"],
    ["7-ELEVEN STORE 33921", "7-ELEVEN STORE"],
    ["[OP]RECURRING PYMNT 9SEP2026, CURSOR, AI POWERED ID CA", "CURSOR"],
    ["[OP]RECURRING PYMNT 26OCT2026, SPOTIFY P4871C6353 SWE", "SPOTIFY"],
    ["[OP]RECURRING PYMNT 27SEP2026, OPENAI CHATGPT SUBSC CA 113.00X1.451061946", "OPENAI CHATGPT SUBSC"],
    ["[OP]RECURRING PYMNT 29SEP2026, T3 CHAT CA 9.04X1.453539823", "T3 CHAT"],
    ["[OP]ONLINE PURCHASE 7SEP2026, TIM HORTONS 6997 ON", "TIM HORTONS"],
    ["[OP]ONLINE PURCHASE 16SEP2026, AMZN MKTP CA 5R72P5VJ ON", "AMAZON"],
    ["[OP]ONLINE PURCHASE 14DEC2026, LINK.COM OPENROUTER, BC", "LINK.COM OPENROUTER"],
    ["[PR]62067 MACS CONV, ELMIRA ON CAN", "MACS"],
    ["[PR]01727 MACS CONV, MOUNT FORES ON CAN", "MACS"],
    ["[PR]PETRO-CANADA 00, LISTOWEL ON CAN", "PETRO-CANADA"],
    ["[TF]9999990318 RTCT0000371102", "TRANSFER 0318"],
    ["Debit Card Purchase, ONLINE PURCHASE 28MAY2026, WISPR CA", "WISPR"],
    ["Debit Card Purchase, RECURRING PYMNT 29MAY2025, T3 CHAT CA, 8.00X1.42", "T3 CHAT"],
    ["Debit Card Purchase, ONLINE PURCHASE 5MAR2026, PYN KEYCHRON HK, 8.00X1.42", "PYN KEYCHRON"],
    ["Debit Card Purchase, 01762 MAC'S CONVENIENC", "MACS"],
    ["Debit Card Purchase, #356 SPORT CHEK", "SPORT CHEK"],
    ["Debit Card Purchase, PYM VILLAGE MARKET", "PYM VILLAGE MAR"],
    ["[PR]PYM VILLAGE MAR, WELLESLEY ON CAN", "PYM VILLAGE MAR"],
    ["Debit Card Purchase, COKE_51464209", "COKE"],
    ["Debit Card Purchase, HARVEYS #000257", "HARVEYS"],
    ["Debit Card Purchase, INT'L POS PUR 12JUL2025, POPEYES 13858 MD, 9.00X1.41", "POPEYES"],
    ["Debit Card Purchase, FOOD BASICS 88", "FOOD BASICS"],
    ["Debit Card Purchase, A W STORE # 47", "A&W"],
    ["[CW]INTERAC ETRNSFR SENT, BEN SMITH, 20262832154AF1245", "BEN SMITH"],
    ["[CW]INTERAC ETRNSFR SENT MMF 20262501709ATPUTS", "MMF"],
    ["ABM Withdrawal, 53 ARTHUR ST", "ABM WITHDRAWAL"],
    ["Direct Deposit, ACME IN PAY/PAY", "ACME IN PAY/PAY"],
    ["[DN]ACME IN PAY/PAY", "ACME IN PAY/PAY"],
    ["PURCHASE", "PURCHASE"],
    ["PADDLE STORE", "PADDLE STORE"],
    ["123456", "123456"],
  ])
    assert.equal(merchantKey(raw), want, `from ${raw}`);
  for (const [raw, want] of [
    ["UBER *EATS TORONTO", "Restaurants"],
    ["UBER TRIP", "Rideshare"],
    ["CDN TIRE STORE #00144", "Household"],
    ["COSTCO GAS W12", "Fuel"],
  ]) {
    assert.equal(keyword(raw, true)?.category, want, `from ${raw}`);
  }
});

test("dates, amounts and bank files", () => {
  assert.deepEqual(["$1,234.50", "(20.00)", "20.00-", "5.00 CR", "5.00 DR", "PETRO 5"].map(money), [
    123450,
    -2000,
    -2000,
    500,
    -500,
    null,
  ]);
  for (const [text, format] of [
    ["2026-01-31", "%Y-%m-%d"],
    ["01/31/2026", "%m/%d/%Y"],
    ["31 Jan 2026", "%d %b %Y"],
    ["Jan. 31, 2026", "%b. %d, %Y"],
    ["20260131", "%Y%m%d"],
    ["2026-01-31T10:00:00", "%Y-%m-%d"],
  ]) {
    assert.equal(parseDate(text, format), "2026-01-31", text);
  }
  assert.equal(parseDate("02/30/2026", "%m/%d/%Y"), null);
  assert.equal(advance("2026-02-28", "monthly", 31), "2026-03-31");
  assert.equal(advance("2026-01-15", "semimonthly", 15), "2026-01-30");
  // RBC has two amount columns, Scotia has no header, Amex puts the day first.
  const rbc = parseCsv(
    '"Account Type","Account Number","Transaction Date","Cheque Number","Description 1","Description 2","CAD$","USD$"\nVisa,123,1/15/2026,,"LCBO","",-20.00,\nVisa,123,1/16/2026,,"PAYROLL","ACME",100.00,',
  );
  assert.deepEqual(
    rbc.rows.map((r) => [r.date, r.amount, r.text]),
    [
      ["2026-01-15", -2000, "LCBO"],
      ["2026-01-16", 10000, "PAYROLL ACME"],
    ],
  );
  const td = parseCsv(
    "01/15/2026,TIM HORTONS,5.25,,100.00\n01/16/2026,PAYROLL,,1000.00,1100.00\n01/17/2026,ESSO,40.00,,1060.00",
  );
  assert.deepEqual(
    td.rows.map((r) => r.amount),
    [-525, 100000, -4000],
  );
  const ofx = parseOfx(
    "<OFX><STMTTRN><TRNTYPE>DEBIT\n<DTPOSTED>20260105120000\n<TRNAMT>-5.00\n<FITID>A1\n<NAME>TIM &amp; CO\n</STMTTRN></OFX>",
  );
  assert.deepEqual(ofx.rows, [{ date: "2026-01-05", amount: -500, text: "TIM & CO", external: "A1" }]);
});

test("a bank that carries names into the memo reads as one line", () => {
  const row = (id: string, name: string, memo?: string) =>
    `<STMTTRN>\n<DTPOSTED>20260105\n<TRNAMT>-5.00\n<FITID>${id}\n<NAME>${name}${memo ? `\n<MEMO>${memo}` : ""}\n</STMTTRN>`;
  const file = `<OFX>${[
    row("1", "Debit Card Purchase, CANADIAN TI", "RE #123"),
    row("2", "Debit Card Purchase, K-W SURPLUS", " CLE"),
    row("3", "Debit Card Purchase, GREY ROOTS ", "YOUR"),
    row("4", "[PR]PETRO-CANADA 00          LIS", "TOWEL      ON                    CAN  "),
    row("5", "[CW]INTERAC ETRNSFR SENT     DEV", "IN SMITH              20262702241UKHTRC  "),
    row("6", "[OP]ONLINE PURCHASE  7SEP2026TIM", " HORTONS  6997 ON "),
    row("7", "Debit Card Purchase, MARKET"),
  ].join("\n")}</OFX>`;
  const texts = [
    "Debit Card Purchase, CANADIAN TIRE #123",
    "Debit Card Purchase, K-W SURPLUS CLE",
    "Debit Card Purchase, GREY ROOTS YOUR",
    "[PR]PETRO-CANADA 00, LISTOWEL ON CAN",
    "[CW]INTERAC ETRNSFR SENT, DEVIN SMITH, 20262702241UKHTRC",
    "[OP]ONLINE PURCHASE 7SEP2026, TIM HORTONS 6997 ON",
    "Debit Card Purchase, MARKET",
  ];
  assert.deepEqual(
    parseOfx(file).rows.map((r) => r.text),
    texts,
  );
  // A memo that isn't a continuation stays its own words.
  assert.equal(
    parseOfx(`<OFX>${row("1", "TIM HORTONS", "Lunch")}${row("2", "A".repeat(32), "Dinner")}</OFX>`).rows[1].text,
    `${"A".repeat(32)} Dinner`,
  );
});

test("importing twice adds nothing, but real repeats survive", (t) => {
  const c = open(t),
    a = c.account("Chequing", "chequing", 100);
  const rows = "2026-01-05,TIM HORTONS #1,-5.00\n2026-01-05,TIM HORTONS #1,-5.00\n2026-01-06,PAYROLL ACME,1000.00";
  assert.equal(c.load(a, rows).imported, 3);
  assert.equal(c.balance(a), 1090);
  assert.equal(c.load(a, rows).imported, 0);
  assert.equal(c.load(a, `${rows}\n2026-01-07,LCBO,-20.00`).imported, 1);
});
