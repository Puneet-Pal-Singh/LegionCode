import { app, BrowserWindow, session, shell } from "electron";
import { join } from "node:path";
import { getDesktopProtectedProfilePath, prepareDesktopPrivateDirectory } from "./desktop-private-profile";
import { getHostedAgentsLocation, hostedAgentExternalLink } from "./hosted-agents-location";

/** Hosts the canonical Web client in a session without any Desktop preload. */
export class HostedAgentsWindow {
  private active: { window: BrowserWindow; loaded: Promise<void> } | undefined;

  constructor(private readonly localPreview: boolean) {}

  async open(owner: BrowserWindow): Promise<void> {
    if (this.active && !this.active.window.isDestroyed()) {
      const { window, loaded } = this.active;
      await loaded;
      if (window.isMinimized()) window.restore();
      window.focus();
      return;
    }

    const location = getHostedAgentsLocation(this.localPreview);
    const protectedProfile = getDesktopProtectedProfilePath(app.getPath("userData"));
    prepareDesktopPrivateDirectory(protectedProfile);
    const sessionPath = join(protectedProfile, location.sessionDirectory);
    prepareDesktopPrivateDirectory(sessionPath);
    const hostedSession = session.fromPath(sessionPath);
    hostedSession.setPermissionCheckHandler(() => false);
    hostedSession.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
    const window = new BrowserWindow({
      parent: owner,
      width: 1120,
      height: 760,
      minWidth: 640,
      minHeight: 480,
      show: false,
      title: location.title,
      backgroundColor: "#0b1020",
      webPreferences: {
        session: hostedSession,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webviewTag: false,
      },
    });
    const { webContents } = window;
    webContents.on("will-frame-navigate", (event) => {
      if (!event.isMainFrame || !location.allowsNavigation(event.url)) event.preventDefault();
    });
    webContents.on("will-redirect", (event) => {
      if (!event.isMainFrame || !location.allowsNavigation(event.url)) event.preventDefault();
    });
    webContents.setWindowOpenHandler(({ url }) => {
      const externalUrl = hostedAgentExternalLink(url);
      if (externalUrl) void shell.openExternal(externalUrl).catch(() => {});
      return { action: "deny" };
    });
    webContents.on("will-attach-webview", (event) => event.preventDefault());
    window.on("page-title-updated", (event) => event.preventDefault());
    window.once("ready-to-show", () => window.show());
    const closeWithOwner = () => { if (!window.isDestroyed()) window.destroy(); };
    owner.once("closed", closeWithOwner);
    window.once("closed", () => {
      owner.off("closed", closeWithOwner);
      if (this.active?.window === window) this.active = undefined;
    });

    const loaded = window.loadURL(location.startUrl).catch(() => {
      if (!window.isDestroyed()) window.destroy();
      throw new Error("The Cloud agents page could not load");
    });
    this.active = { window, loaded };
    await loaded;
  }
}
