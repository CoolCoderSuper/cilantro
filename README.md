# Cilantro

A personal finance app for Windows. Everything stays in one SQLite file on your computer, at `%LOCALAPPDATA%\Cilantro\cilantro.db`.

- `npm start` builds and opens the app.
- `npm test` runs the tests.
- `npm run installer` makes `release/Cilantro Setup.exe`.

Set `CILANTRO_DB` to a file path to use a different data file.

## How it fits together

`src/commands.ts` lists everything the app can do. Agents get a shorter list, in `src/agent/tools.ts`, through the MCP server (`src/mcp.ts`). Its tools take names instead of ids, do several commands' jobs each, and give shorter answers. They call the same functions, and a test fails if the app has a command that no agent tool covers. SQLite triggers in `src/db.ts` record each changed row, which is how undo works for every command.

`src/schema.ts` is the whole database. There are no upgrade steps yet, so changing a table means converting your own file by hand. Raise `VERSION` in `src/db.ts` when you do.

Files in `src/` import in one direction, and a test fails if any two form a loop. `src/ledger.ts` has the basic steps for writing and linking transactions. The files for accounts, categories, categorizing, bills, loans and investments build on it.

Each screen is a file in `ui/src/screens`. The two biggest also have a folder of parts, `report` and `investment`. Run `npm run format` after editing, which keeps lines under 120 characters.

To connect an agent, open Settings in the app, press Copy prompt, and paste it to the agent. The agent works even while the window is closed.
