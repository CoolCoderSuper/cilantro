import { contextBridge, ipcRenderer, webUtils } from "electron";

/** Calls f for each message from the main process. Gives back a way to stop. */
function listen<T extends unknown[]>(channel: string, f: (...args: T) => void) {
  const listener = (_: unknown, ...args: unknown[]) => f(...(args as T));
  ipcRenderer.on(channel, listener);
  return () => void ipcRenderer.off(channel, listener);
}

const bridge = {
  run: (name: string, args: object): Promise<{ ok: unknown } | { error: string }> =>
    ipcRenderer.invoke("run", name, args),
  agentPrompt: (): Promise<string> => ipcRenderer.invoke("agent-prompt"),
  pickFiles: (): Promise<string[]> => ipcRenderer.invoke("pick-files"),
  /** Asks where to save. Gives back the path, or null if you changed your mind. */
  saveFile: (name: string, text: string): Promise<{ ok: string | null } | { error: string }> =>
    ipcRenderer.invoke("save-file", name, text),
  pathOf: (file: File) => webUtils.getPathForFile(file),
  onChanged: (f: () => void) => listen("changed", f),
  /** Something went wrong that nobody was waiting on. */
  onProblem: (f: (text: string) => void) => listen("problem", f),
};
export type Bridge = typeof bridge;
contextBridge.exposeInMainWorld("cilantro", bridge);
