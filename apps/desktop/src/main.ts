import crypto from "node:crypto";
import path from "node:path";
import { DesktopBridge } from "./bridge.js";
import { buildDesktopHtml } from "./renderer.js";
import { SecretVault, type SafeStorageAdapter } from "./vault.js";

export interface ElectronWindowOptions {
  width: number;
  height: number;
  webPreferences: {
    contextIsolation: true;
    nodeIntegration: false;
    sandbox: true;
    preload?: string;
  };
}

export function createElectronWindowOptions(
  preloadPath?: string
): ElectronWindowOptions {
  return {
    width: 1200,
    height: 820,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      ...(preloadPath ? { preload: preloadPath } : {}),
    },
  };
}

export async function startDesktopApp(workspaceRoot = process.cwd()): Promise<void> {
  // Dynamically load Electron only when launched in a desktop runtime.
  const electronMod = (await import("electron" as string)) as {
    app: {
      whenReady(): Promise<void>;
      getPath(name: string): string;
      on(event: string, listener: () => void): void;
      quit(): void;
    };
    BrowserWindow: new (opts: ElectronWindowOptions) => {
      loadURL(url: string): Promise<void>;
      webContents: { send(channel: string, payload: unknown): void };
    };
    ipcMain: {
      handle(
        channel: string,
        handler: (_event: unknown, ...args: unknown[]) => unknown
      ): void;
    };
    safeStorage: SafeStorageAdapter;
  };

  await electronMod.app.whenReady();
  const userDataDir = electronMod.app.getPath("userData");
  const vault = new SecretVault(
    path.join(userDataDir, "hintloop-vault.json"),
    electronMod.safeStorage
  );
  const catalogPath = path.resolve(
    path.dirname(new URL(import.meta.url).pathname),
    "..",
    "..",
    "..",
    "shared",
    "catalog.json"
  );

  let mainWindow: {
    loadURL(url: string): Promise<void>;
    webContents: { send(channel: string, payload: unknown): void };
  } | null = null;

  const bridge = new DesktopBridge({
    workspaceRoot,
    catalogPath,
    vault,
    onEvent: (evt) => mainWindow?.webContents.send("hintloop:event", evt),
  });

  electronMod.ipcMain.handle("hintloop:status", () => bridge.getStatus());
  electronMod.ipcMain.handle("hintloop:setOfflineMode", (_e, enabled) =>
    bridge.setOfflineMode(Boolean(enabled))
  );
  electronMod.ipcMain.handle("hintloop:setSecret", (_e, key, value) =>
    bridge.setSecret(String(key), String(value))
  );
  electronMod.ipcMain.handle("hintloop:runTask", (_e, task) =>
    bridge.runTask(String(task))
  );
  electronMod.ipcMain.handle("hintloop:submitApproval", (_e, id, dec) =>
    bridge.submitApproval(
      String(id),
      dec as { approved: boolean; corrections?: string[]; answer?: string }
    )
  );
  electronMod.ipcMain.handle("hintloop:stopPreview", (_e, serverId) =>
    bridge.stopPreviewServers(
      serverId !== undefined ? String(serverId) : undefined
    )
  );
  electronMod.ipcMain.handle("hintloop:exportTranscript", () =>
    bridge.exportTranscript()
  );

  mainWindow = new electronMod.BrowserWindow(createElectronWindowOptions());
  const nonce = crypto.randomBytes(16).toString("hex");
  const html = buildDesktopHtml(nonce, path.basename(workspaceRoot));
  await mainWindow.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
  );
}
