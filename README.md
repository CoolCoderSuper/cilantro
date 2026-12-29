<img src="assets/icon.svg" width="88" alt="">

# Cilantro

Some people think cilantro tastes like soap. Those people can keep using Quicken.

For everyone else, this is a personal finance app for Canadians. It's quick, it stays on your computer, and your AI agent can run the whole thing.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/inbox-dark.png">
  <img src="assets/screenshots/inbox-light.png" alt="The Cilantro inbox, with transactions grouped by shop and a category suggested for most of them">
</picture>

## Why it exists

Doing your finances shouldn't take longer than earning the money did.

Quicken wanted me to label my bank statement one line at a time, and its guesses were no help. Other apps were slow, or wouldn't track an investment unless it came from a broker they knew. None of them had a proper way to let an agent do the boring parts.

So I grew my own.

## What's in it

- **An inbox that empties.** Transactions are grouped by shop, so seven trips to Tim Hortons take one press of Enter. File a shop the same way three times and Cilantro stops asking.
- **Bills it finds for you.** It spots the charges and paycheques that repeat, then shows what's due and when.
- **Investments that follow your formula.** Type in the deposits, write the math, and watch it grow. It also reads BMO InvestorLine files and gets share prices from Yahoo Finance.
- **Loans, including Canadian mortgages.** See when you'll be done, and how much sooner if you pay a little extra.
- **Reports.** Use the ones that come with it, build your own, or write SQL.
- **Undo for everything.** That includes the 400 rows your agent just changed. History shows which one of you did it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/investment-dark.png">
  <img src="assets/screenshots/investment-light.png" alt="An investment that grows by a custom formula, with a chart of its value and its deposits">
</picture>

That cabin fund isn't connected to any bank. It's four deposits and `deposit * (1 + rate) ^ years`.

## Let your agent do the dishes

Cilantro has an MCP server. Your agent can do anything you can do in the app, and a test fails if that ever stops being true.

Open Settings, press **Copy prompt**, and paste it to your agent. It connects itself, and it works even when the app is closed. Then ask for something:

> Clear my inbox. If you're not sure about one, leave it and tell me why.

> How much did I spend on coffee this year? Be gentle.

> What happens to my mortgage if I add $200 to every payment?

No tool can move real money. If your agent makes a mess of your records, undo cleans it up.

## Your money is your business

Everything lives in one SQLite file on your computer, at `%LOCALAPPDATA%\Cilantro\cilantro.db`. There's no account to make, no server, and nobody counting your clicks.

The app sends out one thing, which is ticker symbols and currencies, so Yahoo Finance can send back prices. You can turn that off in Settings. If you connect an agent, whatever it reads goes to the company that runs it.

## Install

Cilantro runs on Windows, and for now you build it from seed. You need [Node](https://nodejs.org) 24 or newer.

To get your transactions in, download a CSV, OFX or QFX file from your bank and drop it on the window. Don't worry about overlapping dates. It skips what it already has.

## Not on the menu

- **Bank feeds, yet.** Canadian banks don't make this easy. Until they do, you download a file and drop it in.
- **Banks I don't use.** BMO works best, because it's mine. Files from other banks should import, but I haven't tested them. If yours doesn't, submit a PR.
- **American banks.** Nothing personal.

I add what I need for my own finances. If you need something else, pull requests are welcome, and so are forks.

## In the kitchen

It's Electron, TypeScript, React and SQLite.

| Command | What it does |
|---|---|
| `npm start` | Builds and opens the app |
| `npm test` | Runs the tests |
| `npm run format` | Formats the code |
| `npm run installer` | Makes the installer |

Set `CILANTRO_DB` to a file path to use a different data file. Please do that before you experiment on your real one.

- `src/commands.ts` lists everything the app can do.
- `src/agent/tools.ts` is the shorter list agents get. It calls the same functions.
- `src/schema.ts` is the whole database. There are no upgrade steps yet, so if you change a table, raise `VERSION` in `src/db.ts` and convert your own file by hand.
- `src/db.ts` has the triggers that record every changed row, which is how undo works for everything.
- `ui/src/screens` has a file for each screen.

Files in `src` import in one direction, and a test fails if two of them form a loop.

AI wrote most of this code, and then it had to go back and clean it all up. Have a look around. Shoes off, please.
