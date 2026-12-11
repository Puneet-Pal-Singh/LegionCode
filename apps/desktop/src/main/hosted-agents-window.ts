import { app, BrowserWindow, dialog, net, session, shell } from "electron";
import { join } from "node:path";
import { getDesktopProtectedProfilePath, prepareDesktopPrivateDirectory } from "./desktop-private-profile";
import { getHostedAgentsLocation, hostedAgentExternalLink } from "./hosted-agents-location";
import { supportsHostedAgents } from "./hosted-agents-readiness";
import { signInThroughBrowser, type HostedSignInIntent } from "./hosted-browser-sign-in";
import type { HostedAgentsOpenResult } from "../shared/desktop-api";

/** Hosts the canonical Web client in a session without any Desktop preload. */
export class HostedAgentsWindow {
  private window: BrowserWindow | undefined;
  private opening: Promise<HostedAgentsOpenResult> | undefined;

  constructor(private readonly localPreview: boolean) {}

  async open(owner: BrowserWindow): Promise<HostedAgentsOpenResult> {
    if (this.opening) return this.opening;
    const window = this.window;
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
      return "opened";
    }
    this.opening = this.create(owner).finally(() => { this.opening = undefined; });
    return this.opening;
  }

  private async create(owner: BrowserWindow): Promise<HostedAgentsOpenResult> {
    const location = getHostedAgentsLocation(this.localPreview);
    if (!(await supportsHostedAgents(location, net.fetch))) return "update-required";
    if (owner.isDestroyed()) throw new Error("Desktop is closing");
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
    let signingIn = false;
    const launchSignIn = async (intent: HostedSignInIntent): Promise<void> => {
      if (signingIn) return;
      signingIn = true;
      const currentUrl = webContents.getURL();
      const destination = location.allowsNavigation(currentUrl) ? currentUrl : location.startUrl;
      try {
        if (!await signInThroughBrowser({ brainOrigin: location.brainOrigin, hostedSession, intent, window })
          || window.isDestroyed()) return;
        if (window.isMinimized()) window.restore();
        app.focus({ steal: true });
        window.focus();
        await window.loadURL(destination);
      } catch {
        if (!window.isDestroyed()) {
          void dialog.showMessageBox(window, {
            type: "warning",
            message: "The Cloud agents page could not load",
            detail: "Close this window and open Cloud agents again to resume.",
          }).catch(() => undefined);
        }
      } finally {
        signingIn = false;
      }
    };
    webContents.on("will-frame-navigate", (event) => {
      if (event.isMainFrame && location.allowsNavigation(event.url)) return;
      event.preventDefault();
      const intent = event.isMainFrame ? location.signInIntent(event.url) : undefined;
      if (intent) void launchSignIn(intent);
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
      if (this.window === window) this.window = undefined;
    });

    this.window = window;
    try {
      await window.loadURL(location.startUrl);
    } catch {
      if (!window.isDestroyed()) window.destroy();
      throw new Error("The Cloud agents page could not load");
    }
    return "opened";
  }
}
