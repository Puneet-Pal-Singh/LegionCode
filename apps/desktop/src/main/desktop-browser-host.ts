import { captureLocalPreview } from "./local-preview-capture";
import { inspectBrowserElement } from "./browser-element-inspector";
import type { BrowserElement, BrowserPoint } from "../shared/browser-annotation";
import { WebMcpDocument } from "./mcp/web-document";
import { webPages } from "../shared/web-mcp";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { BrowserWindow, clipboard, dialog, session, shell, WebContentsView, type IpcMainInvokeEvent, type Session } from "electron";
import {
  BROWSER_EVENT_CHANNEL, BROWSER_TAB_LIMIT, BrowserCommandSchema, BrowserScreenshotSchema, BrowserUrlSchema,
  type BrowserCommand, type BrowserDeviceViewport, type BrowserEvent,
} from "../shared/desktop-browser";

type BrowserBounds = Extract<BrowserCommand, { operation: "layout" }>["bounds"];

function createBrowserSession(): Session {
  const isolated = session.fromPartition(`legioncode-browser-${randomUUID()}`, { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  isolated.on("will-download", (event) => event.preventDefault());
  return isolated;
}

class BrowserTab {
  readonly webMcp: WebMcpDocument;

  async discoverWebMcp() {
    if (!this.closed && !this.error && !this.loading && this.url) return this.webMcp.discover();
  }

  private readonly view: WebContentsView;
  private url: string | null = null;
  private loading = false;
  private error: BrowserEvent["error"] = null;
  private bounds: BrowserBounds = null;
  private device: BrowserDeviceViewport | null = null;
  private appliedDevice: string | null = null;
  private closed = false;
  private findRequest: { id: number; query: string } | null = null;
  private findResult: BrowserEvent["find"] = null;
  private findShortcut = 0;
  private savedScreenshotPath: string | null = null;

  constructor(
    private readonly window: BrowserWindow,
    private readonly id: string,
    browserSession: Session,
    private zoom: number,
    private readonly send: (event: BrowserEvent) => void,
  ) {
    this.view = new WebContentsView({
      webPreferences: {
        session: browserSession, sandbox: true, contextIsolation: true, nodeIntegration: false,
        spellcheck: false, navigateOnDragDrop: false,
      },
    });
    this.view.setVisible(false);
    this.view.setBackgroundColor("#111113");
    window.contentView.addChildView(this.view);
    const contents = this.view.webContents;
    this.webMcp = new WebMcpDocument(contents);
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-frame-navigate", (event) => {
      if (event.isMainFrame && !BrowserUrlSchema.safeParse(event.url).success) event.preventDefault();
    });
    contents.on("will-redirect", (event) => {
      if (event.isMainFrame && !BrowserUrlSchema.safeParse(event.url).success) event.preventDefault();
    });
    contents.on("page-title-updated", () => this.publish());
    contents.on("found-in-page", (_event, result) => {
      if (!result.finalUpdate || this.findRequest?.id !== result.requestId) return;
      this.findResult = { query: this.findRequest.query, active: Math.max(0, result.activeMatchOrdinal), matches: Math.max(0, result.matches) };
      this.publish();
    });
    contents.on("before-input-event", (event, input) => {
      if (!this.url || this.error || input.type !== "keyDown" || input.isAutoRepeat) return;
      const modifier = process.platform === "darwin" ? input.meta : input.control;
      if (modifier && !input.alt && !input.shift && input.key.toLowerCase() === "f") {
        event.preventDefault();
        this.findShortcut += 1;
        this.publish();
      }
    });
    contents.on("did-start-navigation", (event) => {
      if (event.isMainFrame) this.webMcp.clear();
      if (!event.isMainFrame || event.isSameDocument || !BrowserUrlSchema.safeParse(event.url).success) return;
      this.findRequest = null;
      this.findResult = null;
      this.url = event.url;
      this.error = null;
      this.loading = true;
      this.layout(this.bounds);
      this.publish();
    });
    contents.on("did-navigate", (_event, url) => this.didNavigate(url));
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (isMainFrame) this.didNavigate(url);
    });
    contents.on("did-stop-loading", () => { this.loading = false; this.publish(); });
    contents.on("did-fail-load", (_event, code, _description, url, isMainFrame) => {
      if (isMainFrame && code !== -3 && url === this.url) this.fail("load");
    });
    contents.on("render-process-gone", () => {
      this.appliedDevice = null;
      this.fail("crash");
    });
    this.publish();
  }

  private didNavigate(url: string): void {
    if (!BrowserUrlSchema.safeParse(url).success) return;
    this.url = url;
    this.error = null;
    if (this.view.getVisible()) this.applyZoom();
    this.publish();
  }

  private fail(error: NonNullable<BrowserEvent["error"]>): void {
    this.webMcp.clear();
    this.error = error;
    this.loading = false;
    this.layout(this.bounds);
    this.publish();
  }

  private publish(): void {
    const { webContents } = this.view;
    if (this.closed || webContents.isDestroyed()) return;
    this.send({
      id: this.id, url: this.url, title: (this.error ? "" : webContents.getTitle()).slice(0, 500),
      loading: this.loading, canGoBack: webContents.navigationHistory.canGoBack(),
      canGoForward: webContents.navigationHistory.canGoForward(), error: this.error, zoom: this.zoom,
      find: this.findResult, findShortcut: this.findShortcut,
    });
  }

  navigate(url: string): void {
    this.webMcp.clear();
    this.url = url;
    this.loading = true;
    this.error = null;
    this.layout(this.bounds);
    this.publish();
    void this.view.webContents.loadURL(url).catch((error: unknown) => {
      if (this.closed || this.url !== url || (error instanceof Error && error.message.includes("ERR_ABORTED"))) return;
      this.fail("load");
    });
  }

  back(): void {
    const history = this.view.webContents.navigationHistory;
    if (history.canGoBack()) history.goBack();
  }

  forward(): void {
    const history = this.view.webContents.navigationHistory;
    if (history.canGoForward()) history.goForward();
  }

  reload(ignoreCache = false): void {
    if (!this.url) return;
    if (this.error) this.navigate(this.url);
    else if (ignoreCache) this.view.webContents.reloadIgnoringCache();
    else this.view.webContents.reload();
  }

  find(query: string, direction: Extract<BrowserCommand, { operation: "find" }>["direction"]): void {
    if (!this.url || this.loading || this.error) return;
    const request = this.view.webContents.findInPage(query, {
      forward: direction !== "previous", findNext: direction === "start" || this.findRequest?.query !== query,
    });
    this.findRequest = { id: request, query };
  }

  stopFind(): void {
    this.findRequest = null;
    this.findResult = null;
    this.view.webContents.stopFindInPage("clearSelection");
    this.publish();
  }

  openDevTools(): void {
    if (this.url && !this.error) this.view.webContents.openDevTools({ mode: "detach" });
  }

  setZoom(percent: number): void {
    if (!this.url || this.error) return;
    this.zoom = percent;
    this.applyZoom();
    this.publish();
  }

  private applyZoom(): void {
    const contents = this.view.webContents;
    const factor = this.zoom / 100;
    if (Math.abs(contents.getZoomFactor() - factor) > 0.001) contents.setZoomFactor(factor);
  }

  async inspectElement(url: string, point: BrowserPoint): Promise<BrowserElement | null> {
    if (this.closed || this.loading || this.error || this.url !== url) return null;
    const result = await inspectBrowserElement(this.view.webContents, point);
    return this.url === url && !this.loading ? result : null;
  }

  private comparing = false;

  async comparePreview(url: string): Promise<string> {
    const ready = () => !this.closed && !this.loading && !this.error && this.url === url &&
      !this.view.webContents.isDestroyed() && this.view.webContents.getURL() === url;
    if (this.comparing || !ready()) throw new Error("Local preview is unavailable");
    this.comparing = true;
    try {
      const png = await captureLocalPreview(createBrowserSession(), url);
      if (!ready()) throw new Error("Local preview changed during capture");
      return png;
    } finally {
      this.comparing = false;
    }
  }

  async capture(): Promise<string> {
    if (this.closed || !this.url || this.error || this.loading) throw new Error("Preview is unavailable");
    const image = await this.view.webContents.capturePage(undefined, { stayHidden: true });
    if (image.isEmpty()) throw new Error("Preview is unavailable");
    return BrowserScreenshotSchema.parse(image.toDataURL());
  }

  async saveScreenshot(png: string): Promise<boolean> {
    const bytes = Buffer.from(png.slice("data:image/png;base64,".length), "base64");
    if (!bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      throw new Error("Invalid screenshot");
    }
    const result = await dialog.showSaveDialog(this.window, {
      title: "Save preview screenshot",
      defaultPath: "preview.png",
      filters: [{ name: "PNG image", extensions: ["png"] }],
    });
    if (result.canceled || !result.filePath) return false;
    await writeFile(result.filePath, bytes);
    this.savedScreenshotPath = result.filePath;
    return true;
  }

  showSavedScreenshot(action: "copy" | "reveal"): void {
    if (!this.savedScreenshotPath) return;
    if (action === "copy") clipboard.writeText(this.savedScreenshotPath);
    else shell.showItemInFolder(this.savedScreenshotPath);
  }

  layout(bounds: BrowserBounds, device = this.device): void {
    this.bounds = bounds;
    this.device = device;
    if (this.closed || this.window.isDestroyed() || !bounds || this.error || !this.url) {
      this.view.setVisible(false);
      return;
    }
    const zoom = this.window.webContents.getZoomFactor();
    const area = this.window.getContentBounds();
    const x = Math.round(bounds.x * zoom);
    const y = Math.round(bounds.y * zoom);
    const width = Math.max(0, Math.min(area.width - x, Math.round(bounds.width * zoom)));
    const height = Math.max(0, Math.min(area.height - y, Math.round(bounds.height * zoom)));
    this.view.setBounds({ x, y, width, height });
    const visible = width > 0 && height > 0;
    if (visible) {
      this.applyDevice(width, height);
      if (!this.view.getVisible()) this.applyZoom();
    }
    this.view.setVisible(visible);
  }

  private applyDevice(width: number, height: number): void {
    const contents = this.view.webContents;
    if (!this.device) {
      if (this.appliedDevice !== null) contents.disableDeviceEmulation();
      this.appliedDevice = null;
      return;
    }
    const viewSize = { width: this.device.width, height: this.device.height };
    const scale = this.device.scalePercent === undefined
      ? Math.min(1, width / viewSize.width, height / viewSize.height)
      : this.device.scalePercent / 100 * this.window.webContents.getZoomFactor();
    const key = JSON.stringify([this.device, scale]);
    if (this.appliedDevice === key) return;
    contents.enableDeviceEmulation({
      screenPosition: this.device.mobile ? "mobile" : "desktop", screenSize: viewSize,
      viewSize, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, scale,
    });
    this.appliedDevice = key;
  }

  close(): void {
    if (this.closed) return;
    this.webMcp.clear();
    this.closed = true;
    if (!this.window.isDestroyed()) this.window.contentView.removeChildView(this.view);
    if (!this.view.webContents.isDestroyed()) this.view.webContents.close({ waitForBeforeUnload: false });
  }
}

type BrowserWindowState = { session: Session; tabs: Map<string, BrowserTab> };

export class DesktopBrowserHost {
  private readonly windows = new Map<number, BrowserWindowState>();

  async listWebMcp(sender: number, discover: boolean) {
    const tabs = Array.from(this.windows.get(sender)?.tabs.values() ?? []);
    const pages = await Promise.all(tabs.map(tab => discover
      ? tab.discoverWebMcp().catch(() => undefined) : tab.webMcp.snapshot));
    return webPages.parse(pages.filter(page => page !== undefined));
  }

  findWebMcp(revision: string) {
    for (const state of this.windows.values()) {
      for (const tab of state.tabs.values()) if (tab.webMcp.snapshot?.revision === revision) return tab.webMcp;
    }
  }

  dispatch(event: IpcMainInvokeEvent, input: unknown): void | Promise<string | boolean | BrowserElement | null> {
    const command = BrowserCommandSchema.parse(input);
    const senderId = event.sender.id;
    let state = this.windows.get(senderId);
    if (command.operation === "open") {
      const window = BrowserWindow.fromWebContents(event.sender);
      const frame = event.senderFrame;
      if (!window || !frame || state?.tabs.has(command.id) || (state?.tabs.size ?? 0) >= BROWSER_TAB_LIMIT)
        throw new Error("Unable to open another browser tab");
      state ??= { session: createBrowserSession(), tabs: new Map() };
      this.windows.set(senderId, state);
      const tab = new BrowserTab(window, command.id, state.session, command.zoom ?? 100, (value) => {
        if (!frame.detached && !window.isDestroyed()) frame.send(BROWSER_EVENT_CHANNEL, value);
      });
      state.tabs.set(command.id, tab);
      if (command.url) tab.navigate(command.url);
      return;
    }
    const tab = state?.tabs.get(command.id);
    if (!tab || !state) return;
    switch (command.operation) {
      case "navigate": tab.navigate(command.url); break;
      case "layout":
        if (command.bounds) {
          for (const [id, other] of state.tabs) if (id !== command.id) other.layout(null);
        }
        tab.layout(command.bounds, command.device);
        break;
      case "back": tab.back(); break;
      case "forward": tab.forward(); break;
      case "reload": tab.reload(); break;
      case "hard-reload": tab.reload(true); break;
      case "devtools": tab.openDevTools(); break;
      case "zoom": tab.setZoom(command.percent); break;
      case "find": tab.find(command.query, command.direction); break;
      case "stop-find": tab.stopFind(); break;
      case "compare-preview": return tab.comparePreview(command.url);
      case "capture": return tab.capture();
      case "inspect-element": return tab.inspectElement(command.url, command.point);
      case "save-screenshot": return tab.saveScreenshot(command.png);
      case "copy-screenshot-path": tab.showSavedScreenshot("copy"); break;
      case "reveal-screenshot": tab.showSavedScreenshot("reveal"); break;
      case "close": tab.close(); state.tabs.delete(command.id); break;
    }
  }

  closeForSender(sender: number): void {
    const state = this.windows.get(sender);
    this.windows.delete(sender);
    for (const tab of state?.tabs.values() ?? []) tab.close();
  }
}
