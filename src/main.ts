// The desktop window.
import { writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { BrowserWindow, Menu, app, dialog, ipcMain, nativeTheme, shell } from "electron";
import { databasePath, execute } from "./commands.ts";
import { Db } from "./db.ts";
import { Unavailable, fetchPrices, savePrices, wanted } from "./prices.ts";

/** Tells any agent how to connect itself to this install. Electron runs the script as plain Node. */
function agentPrompt() {
  const command = process.execPath,
    script = join(__dirname, "mcp.cjs");
  const env = { ELECTRON_RUN_AS_NODE: "1", ...(process.env.CILANTRO_DB && { CILANTRO_DB: process.env.CILANTRO_DB }) };
  return `Connect yourself to Cilantro, my personal finance app. It has an MCP server that runs on this computer and talks over stdio.

Name: cilantro
Command: ${command}
Argument: ${script}
${Object.entries(env)
  .map(([k, v]) => `Environment variable: ${k}=${v}`)
  .join("\n")}

The same thing as JSON, which many apps accept:

${JSON.stringify({ mcpServers: { cilantro: { command, args: [script], env } } }, null, 2)}

1. Add it to your own MCP settings, for my whole user account and not just one project. Use your own command or settings file for this, and convert the JSON if your format is different. Keep any servers that are already there.
2. Include the environment variable. Without it, the command opens the app's window instead of the server.
3. If you need to restart or reload before new tools appear, tell me how.
4. Once the tools appear, call "status" to check the connection and tell me what it says. Don't change any of my records until I ask.

If you can't add MCP servers but you can run commands, start the command yourself and speak MCP to it: one JSON-RPC message per line, over stdin and stdout.
`;
}

/** Prices are asked for when they're over 15 minutes old, or as soon as there's a new share. */
function priceUpdater(db: Db, win: BrowserWindow) {
  let asking = false;
  let again = 0;
  let reported = "";
  return async () => {
    if (asking || Date.now() < again) return;
    asking = true;
    try {
      const list = wanted(db);
      if (!list.length) return;
      const got = await fetchPrices(list);
      if (win.isDestroyed()) return;
      db.transaction(() => savePrices(db, got));
      reported = "";
      win.webContents.send("changed");
    } catch (e) {
      again = Date.now() + 2 * 60_000;
      // Being offline is normal. The last prices stay, with their date.
      if (e instanceof Unavailable || win.isDestroyed()) return;
      // Anything else is a fault in Cilantro, so say so, but only once for each one.
      console.error("Updating share prices failed", e);
      const problem = `updating share prices failed: ${(e as Error).message}`;
      if (problem !== reported) win.webContents.send("problem", problem);
      reported = problem;
    } finally {
      asking = false;
    }
  };
}

function start() {
  const db = new Db(databasePath());
  Menu.setApplicationMenu(null);
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: "Cilantro",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#161816" : "#ffffff",
    webPreferences: { preload: join(__dirname, "preload.cjs"), sandbox: true },
  });
  win.once("ready-to-show", () => win.show());
  // The window only ever shows our own page.
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });

  const refreshPrices = priceUpdater(db, win);

  // The one bridge from the interface to the core. Same commands the MCP server has.
  ipcMain.handle("run", async (_, name: string, args: unknown) => {
    try {
      const ok = await execute(db, "you", name, args);
      if (ok.change_id) void refreshPrices();
      return { ok };
    } catch (e) {
      return { error: (e as Error).message };
    }
  });
  ipcMain.handle("agent-prompt", agentPrompt);
  ipcMain.handle("pick-files", async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Bank files", extensions: ["csv", "ofx", "qfx", "txt"] }],
    });
    return r.filePaths;
  });
  ipcMain.handle("save-file", async (_, name: string, text: string) => {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: join(app.getPath("documents"), basename(name)),
      filters: [{ name: "Spreadsheet", extensions: ["csv"] }],
    });
    if (r.canceled || !r.filePath) return { ok: null };
    // The mark at the start is how Excel knows the text is UTF-8.
    try {
      await writeFile(r.filePath, `\ufeff${text}`);
    } catch (e) {
      return {
        error:
          (e as NodeJS.ErrnoException).code === "EBUSY"
            ? "that file is open in another program. Close it there and try again"
            : (e as Error).message,
      };
    }
    return { ok: r.filePath };
  });

  // An agent writes from its own process. SQLite bumps this number when another connection commits.
  let last = db.value("PRAGMA data_version");
  const watch = setInterval(() => {
    const now = db.value("PRAGMA data_version");
    if (now !== last) {
      win.webContents.send("changed");
      void refreshPrices();
    }
    last = now;
  }, 400);
  const prices = setInterval(refreshPrices, 60_000);
  win.webContents.once("did-finish-load", () => void refreshPrices());
  win.on("closed", () => {
    clearInterval(watch);
    clearInterval(prices);
    db.close();
    app.quit();
  });
  app.on("second-instance", () => {
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  void win.loadFile(join(__dirname, "../ui/dist/index.html"));
}

if (app.requestSingleInstanceLock()) {
  void app
    .whenReady()
    .then(start)
    .catch((e: Error) => {
      dialog.showErrorBox("Cilantro could not start", e.message);
      app.exit(1);
    });
} else app.quit();
