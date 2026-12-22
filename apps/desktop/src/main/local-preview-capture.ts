import { BrowserWindow, type Session } from "electron";
import { BrowserScreenshotSchema, LocalPreviewUrlSchema } from "../shared/desktop-browser";

// A fresh, non-persistent browser session per image keeps preview cookies, storage
// and user interactions out of the comparison. Neither capture reloads the user's tab.
export async function captureLocalPreview(isolated: Session, address: string): Promise<string> {
  const url = LocalPreviewUrlSchema.parse(address);
  const origin = new URL(url).origin;
  isolated.webRequest.onBeforeRequest((request, reply) => {
    const target = URL.canParse(request.url) ? new URL(request.url) : null;
    const allowed = target?.origin === origin && !target.username && !target.password &&
      (request.method === "GET" || request.method === "HEAD") &&
      request.resourceType !== "subFrame" &&
      (request.resourceType !== "mainFrame" || request.url === url);
    reply({ cancel: !allowed });
  });
  const preview = new BrowserWindow({
    show: false, width: 1280, height: 800, useContentSize: true, focusable: false,
    webPreferences: {
      session: isolated, sandbox: true, nodeIntegration: false, contextIsolation: true,
      disableDialogs: true, backgroundThrottling: false, spellcheck: false,
    },
  });
  const page = preview.webContents;
  page.setAudioMuted(true);
  page.setWindowOpenHandler(() => ({ action: "deny" }));
  page.on("will-redirect", event => event.preventDefault());
  page.on("will-navigate", event => event.preventDefault());
  page.on("login", (event, _details, _auth, callback) => {
    event.preventDefault();
    callback();
  });
  let ok = false;
  page.on("did-navigate", (_event, location, status) => {
    ok = location === url && status >= 200 && status < 300;
  });
  const unavailable = new Error("Local preview could not be captured");
  const capture = async () => {
    await page.loadURL(url);
    if (!ok || page.getURL() !== url) throw unavailable;
    // Let fonts and two painted frames settle after load. Never accept page
    // contents or a URL supplied by the renderer as screenshot data.
    await page.executeJavaScriptInIsolatedWorld(1001, [{ code:
      "document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))",
    }]);
    const image = await page.capturePage(undefined, { stayHidden: true });
    if (!ok || image.isEmpty() || page.isLoadingMainFrame() || page.getURL() !== url) throw unavailable;
    return BrowserScreenshotSchema.parse(image.resize({ width: 1280 }).toDataURL());
  };
  let deadline: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      capture(),
      new Promise<never>((_, reject) => { deadline = setTimeout(() => reject(unavailable), 15_000); }),
    ]);
  } catch {
    throw unavailable;
  } finally {
    clearTimeout(deadline);
    if (!preview.isDestroyed()) preview.destroy();
    isolated.webRequest.onBeforeRequest((_request, reply) => reply({ cancel: true }));
    await isolated.clearStorageData();
  }
}
