import { ComparePreviewButton } from "./DesktopPreviewComparison";
import { ArrowLeft, ArrowRight, Camera, CircleCheck, EllipsisVertical, Globe2, PanelRight, PictureInPicture2, RotateCw, X } from "lucide-react";
import type { ChatImageAttachmentDraftBinding } from "@legioncode/client-ui";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BrowserCommand, BrowserDeviceViewport, BrowserEvent } from "../../shared/desktop-browser";
import type { BrowserDraftBinding } from "./DesktopBrowserDraft";
import { DesktopBrowserAnnotateIcon } from "./DesktopBrowserAnnotateIcon";
import { DesktopBrowserAnnotation } from "./DesktopBrowserAnnotation";
import { DesktopBrowserDevice, browserDevicePreset, deviceDimension, type DevicePreview } from "./DesktopBrowserDevice";
import { DesktopBrowserResizeHandles } from "./DesktopBrowserResizeHandles";
import { DesktopBrowserFind } from "./DesktopBrowserFind";
import { DesktopBrowserOptions } from "./DesktopBrowserOptions";
import { browserDestination, readBrowserPreferences } from "./browserPreferences";

type ViewBounds = Extract<BrowserCommand, { operation: "layout" }>["bounds"];

function visibleBrowserBounds(viewport: HTMLElement, stage?: HTMLElement | null): ViewBounds {
  if (viewport.closest("[inert]")) return null;
  const area = viewport.getBoundingClientRect();
  const clip = stage?.getBoundingClientRect();
  const x = Math.max(area.left, clip?.left ?? 0, 0);
  const y = Math.max(area.top, clip?.top ?? 0, 0);
  const right = Math.min(area.right, clip?.right ?? window.innerWidth, window.innerWidth);
  const bottom = Math.min(area.bottom, clip?.bottom ?? window.innerHeight, window.innerHeight);
  if (right <= x || bottom <= y) return null;

  // A native guest is drawn above the renderer, so yield its rectangle to open menus and dialogs.
  const overlays = document.querySelectorAll<HTMLElement>(
    'dialog[open], [role="dialog"], [role="menu"], [role="listbox"], .ui-overlay, .lc-dialog-backdrop, .lc-picker-backdrop, .lc-workspace-sidebar-backdrop',
  );
  for (const overlay of overlays) {
    if (overlay.contains(viewport) || !overlay.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const rect = overlay.getBoundingClientRect();
    if (rect.left < right && rect.right > x && rect.top < bottom && rect.bottom > y) return null;
  }
  return { x, y, width: right - x, height: bottom - y };
}

export function DesktopBrowserPanel({
  id, initialUrl, active, floating, onFloat, onDock, onHideFloating, onTitle, browserDraft, browserImageDraft,
}: {
  id: string;
  initialUrl?: string;
  active: boolean;
  floating: boolean;
  onFloat: () => void;
  onDock: () => void;
  onHideFloating: () => void;
  onTitle: (id: string, title: string) => void;
  browserDraft: BrowserDraftBinding;
  browserImageDraft?: ChatImageAttachmentDraftBinding;
}) {
  const workspaceMain = useRef<HTMLElement | null>(null);
  const floatButton = useRef<HTMLButtonElement>(null);
  const dockButton = useRef<HTMLButtonElement>(null);
  const previousFloating = useRef(floating);
  const showing = active || floating;
  const viewport = useRef<HTMLDivElement>(null);
  const deviceStage = useRef<HTMLDivElement>(null);
  const [defaults] = useState(readBrowserPreferences);
  const [device, setDevice] = useState<DevicePreview | null>(() => browserDevicePreset(defaults.viewport));
  const [linked, setLinked] = useState(false);
  const [scalePercent, setScalePercent] = useState<number | null>(null);
  const manualScale = floating ? null : scalePercent;
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const layoutDevice = useRef<BrowserDeviceViewport | null>(null);
  const scheduleLayout = useRef<(() => void) | null>(null);
  const deviceEnabled = device !== null;
  const fittedScale = device && stageSize.width && stageSize.height
    ? Math.min(1, stageSize.width / device.width, stageSize.height / device.height) : 1;
  const previewScale = manualScale === null ? fittedScale : manualScale / 100;
  const optionsButton = useRef<HTMLButtonElement>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const lastFindShortcut = useRef(0);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const annotationButton = useRef<HTMLButtonElement>(null);
  const annotationScreenshot = useRef<(() => string) | null>(null);
  const [annotation, setAnnotation] = useState<{ png: string; url: string; scope: string } | null>(null);
  const [saved, setSaved] = useState<{ png: string; scope: string } | null>(null);
  const [screenshotStatus, setScreenshotStatus] = useState("");
  const [attaching, setAttaching] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [captureMessage, setCaptureMessage] = useState<string | null>(null);
  const optionsArea = useRef<HTMLDivElement>(null);
  const optionsRequest = useRef(0);
  const optionsId = useId();
  const [options, setOptions] = useState<{ png: string | null } | null>(null);
  const [page, setPage] = useState<BrowserEvent | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState(false);

  useLayoutEffect(() => {
    let mounting = true;
    const unsubscribe = window.desktop.onBrowserEvent((event) => {
      if (event.id !== id) return;
      setPage(event);
      if (lastFindShortcut.current !== event.findShortcut) {
        lastFindShortcut.current = event.findShortcut;
        setFindOpen(true);
        requestAnimationFrame(() => { findInput.current?.focus(); findInput.current?.select(); });
      }
      onTitle(id, event.title.trim() || (event.url ? new URL(event.url).hostname : "Browser"));
    });
    void window.desktop.browser({ operation: "open", id, url: initialUrl, zoom: defaults.zoom }).catch(() => {
      if (mounting) setConnectionError(true);
    });
    return () => {
      mounting = false;
      unsubscribe();
      void window.desktop.browser({ operation: "close", id }).catch(() => {});
    };
  }, [id, initialUrl, defaults.zoom, onTitle]);

  useLayoutEffect(() => {
    if (!showing) {
      setOptions(null);
      setCapturing(false);
    }
    return () => { optionsRequest.current += 1; };
  }, [showing]);

  useEffect(() => {
    if (!options) return;
    const dismiss = (event: PointerEvent) => {
      if (!optionsArea.current?.contains(event.target as Node)) {
        optionsRequest.current += 1;
        setOptions(null);
      }
    };
    window.addEventListener("pointerdown", dismiss, true);
    return () => window.removeEventListener("pointerdown", dismiss, true);
  }, [options]);

  useEffect(() => {
    if (previousFloating.current === floating) return;
    previousFloating.current = floating;
    const frame = requestAnimationFrame(() => {
      const target = floating ? dockButton.current : active ? floatButton.current
        : workspaceMain.current?.querySelector<HTMLButtonElement>('[aria-label="Toggle right sidebar"]');
      target?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [floating, active]);

  const optionsOpen = options !== null;
  const covered = optionsOpen || annotation !== null || saved !== null;
  useLayoutEffect(() => {
    const stage = deviceStage.current;
    if (!deviceEnabled || !showing || !stage) return;
    const measure = () => {
      const style = getComputedStyle(stage);
      const width = Math.max(1, stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
      const height = Math.max(1, stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom));
      setStageSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    measure();
    return () => observer.disconnect();
  }, [showing, floating, deviceEnabled]);
  useLayoutEffect(() => {
    layoutDevice.current = device ? {
      width: device.width, height: device.height, mobile: device.mobile,
      scalePercent: manualScale ?? undefined,
    } : null;
    scheduleLayout.current?.();
  }, [device, manualScale]);
  useEffect(() => {
    const element = viewport.current;
    if (!showing || !element) return;
    let request = 0;
    let previous = "";
    const sync = () => {
      cancelAnimationFrame(request);
      request = requestAnimationFrame(() => {
        const viewportSize = layoutDevice.current;
        const stage = viewportSize ? deviceStage.current : null;
        const bounds = covered ? null : visibleBrowserBounds(element, stage);
        const key = JSON.stringify([bounds, viewportSize]);
        if (key === previous) return;
        previous = key;
        void window.desktop.browser({ operation: "layout", id, bounds, device: viewportSize }).catch(() => {});
      });
    };
    const resize = new ResizeObserver(sync);
    const overlays = new MutationObserver(sync);
    resize.observe(element);
    if (deviceStage.current) resize.observe(deviceStage.current);
    overlays.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["hidden", "open", "style", "class", "aria-hidden", "aria-modal", "data-state", "inert", "data-expanded"],
    });
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    scheduleLayout.current = sync;
    sync();
    return () => {
      scheduleLayout.current = null;
      cancelAnimationFrame(request);
      resize.disconnect();
      overlays.disconnect();
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
      void window.desktop.browser({ operation: "layout", id, bounds: null }).catch(() => {});
    };
  }, [showing, floating, id, covered]);

  const pageLoading = page?.loading;
  useEffect(() => {
    if (!showing || !findOpen || pageLoading) return;
    const command: BrowserCommand = findQuery
      ? { operation: "find", id, query: findQuery, direction: "start" }
      : { operation: "stop-find", id };
    void window.desktop.browser(command).catch(() => {});
  }, [showing, findOpen, findQuery, id, pageLoading]);

  const send = (command: BrowserCommand) => {
    void window.desktop.browser(command).catch(() => setConnectionError(true));
  };
  const closeOptions = () => {
    optionsRequest.current += 1;
    setOptions(null);
    optionsButton.current?.focus();
  };
  const toggleDevice = () => {
    optionsRequest.current += 1;
    setOptions(null);
    if (device) {
      setLinked(false);
      setScalePercent(null);
      setDevice(null);
      return;
    }
    const frame = viewport.current?.getBoundingClientRect();
    setDevice({ preset: "Responsive", mobile: false, width: deviceDimension(frame?.width ?? 800),
      height: deviceDimension((frame?.height ?? 640) - 52) });
  };
  const openFind = () => {
    optionsRequest.current += 1;
    setOptions(null);
    setFindOpen(true);
    requestAnimationFrame(() => { findInput.current?.focus(); findInput.current?.select(); });
  };
  const closeFind = () => {
    setFindOpen(false);
    setFindQuery("");
    send({ operation: "stop-find", id });
    optionsButton.current?.focus();
  };
  const toggleOptions = async () => {
    if (options) {
      closeOptions();
      return;
    }
    const request = ++optionsRequest.current;
    const png = hasPreview ? await window.desktop.captureBrowser(id).catch(() => null) : null;
    if (request === optionsRequest.current) setOptions({ png });
  };
  const zoomTo = async (percent: number) => {
    const request = ++optionsRequest.current;
    try {
      await window.desktop.browser({ operation: "zoom", id, percent });
      const png = await window.desktop.captureBrowser(id);
      if (request === optionsRequest.current) setOptions({ png });
    } catch {
      // The live preview will return when options closes.
    }
  };

  const dismissAnnotation = () => {
    setAnnotation(null);
    requestAnimationFrame(() => annotationButton.current?.focus());
  };

  const capture = async (mode: "save" | "annotate") => {
    const request = ++optionsRequest.current;
    setCapturing(true);
    setCaptureMessage(null);
    setSaved(null);
    setScreenshotStatus("");
    try {
      const png = mode === "save" && annotationScreenshot.current
        ? annotationScreenshot.current()
        : await window.desktop.captureBrowser(id);
      if (request !== optionsRequest.current) return;
      if (mode === "annotate") setAnnotation({ png, url, scope: browserDraft.scope });
      else if (await window.desktop.saveBrowserScreenshot(id, png) && request === optionsRequest.current) {
        setSaved({ png, scope: browserDraft.scope });
      }
    } catch {
      if (request === optionsRequest.current) setCaptureMessage("Couldn’t capture the preview. Try again.");
    } finally {
      if (request === optionsRequest.current) setCapturing(false);
    }
  };

  const attachScreenshot = async () => {
    if (!saved || saved.scope !== browserDraft.scope || !browserImageDraft || attaching) return;
    setAttaching(true);
    try {
      const bytes = Uint8Array.from(atob(saved.png.slice("data:image/png;base64,".length)), (character) => character.charCodeAt(0));
      const file = new File([bytes], "browser-preview.png", { type: "image/png" });
      const added = await browserImageDraft.addFiles([file], "upload");
      if (added) {
        setSaved(null);
        setCaptureMessage("Screenshot attached to chat.");
      } else {
        setScreenshotStatus("Check the composer’s attachment requirements.");
      }
    } catch {
      setScreenshotStatus("Couldn’t attach the screenshot.");
    } finally {
      setAttaching(false);
    }
  };

  const error = page?.error;
  const url = page?.url ?? initialUrl ?? "";
  const hasPreview = Boolean(page?.url && !page.loading && !error && !connectionError);
  const browserPaused = annotation !== null || capturing;
  const captureDisabled = !hasPreview || browserPaused || optionsOpen || saved !== null;
  const browser = (
    <div className="desktop-sidebar-browser" onKeyDown={(event) => {
      const shortcut = navigator.platform.startsWith("Mac") ? event.metaKey : event.ctrlKey;
      if (shortcut && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f" && hasPreview && !browserPaused && !saved) {
        event.preventDefault();
        event.stopPropagation();
        openFind();
      }
      if (event.key === "Escape" && annotation) {
        event.preventDefault();
        event.stopPropagation();
        dismissAnnotation();
      } else if (event.key === "Escape" && floating && !event.defaultPrevented) {
        event.stopPropagation();
        onHideFloating();
      }
    }}>
      {floating ? (
        <header className="desktop-floating-browser-header">
          <Globe2 size={14} aria-hidden="true" />
          <span title={url}>{page?.title || (url ? new URL(url).hostname : "Browser")}</span>
          <button ref={dockButton} type="button" className="desktop-sidebar-tab-action"
            aria-label="Dock preview in sidebar" title="Dock preview in sidebar" onClick={onDock}>
            <PanelRight size={16} />
          </button>
          <button type="button" className="desktop-sidebar-tab-action"
            aria-label="Close floating preview" title="Close floating preview" onClick={onHideFloating}>
            <X size={16} />
          </button>
        </header>
      ) : <form className="desktop-sidebar-browser-toolbar" onSubmit={(event) => {
        event.preventDefault();
        if (browserPaused) return;
        const provider = readBrowserPreferences().search;
        const requested = browserDestination(edit ?? url, provider);
        if (!requested) {
          setInputError(provider === "none" ? "Enter an HTTP or HTTPS address." : "Enter a web address or search terms.");
          return;
        }
        setInputError(null);
        setEdit(null);
        if (options) setOptions(null);
        setSaved(null);
        send({ operation: "navigate", id, url: requested });
      }}>
        <div className="desktop-sidebar-browser-history">
          <button type="button" aria-label="Go back" title="Go back" disabled={browserPaused || !page?.canGoBack}
            className="desktop-sidebar-tab-action" onClick={() => { setSaved(null); send({ operation: "back", id }); }}>
            <ArrowLeft size={16} />
          </button>
          <button type="button" aria-label="Go forward" title="Go forward" disabled={browserPaused || !page?.canGoForward}
            className="desktop-sidebar-tab-action" onClick={() => { setSaved(null); send({ operation: "forward", id }); }}>
            <ArrowRight size={16} />
          </button>
          <button type="button" aria-label="Reload page" title="Reload page" disabled={browserPaused || !url}
            className="desktop-sidebar-tab-action" onClick={() => { setSaved(null); send({ operation: "reload", id }); }}>
            <RotateCw size={16} />
          </button>
        </div>
        <input aria-label="Browser address" placeholder={readBrowserPreferences().search === "none" ? "Enter a URL" : "Search or enter a URL"} value={edit ?? url} type="text"
          inputMode="url" autoCapitalize="off" autoComplete="off" spellCheck={false}
          readOnly={browserPaused} aria-invalid={Boolean(inputError)}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => { setEdit(event.target.value); setInputError(null); }} />
        <div className="desktop-browser-toolbar-actions">
          <button ref={annotationButton} type="button" className="desktop-sidebar-tab-action"
            aria-label="Annotate preview" title="Annotate preview" aria-pressed={Boolean(annotation)}
            disabled={!annotation && captureDisabled} onClick={() => {
              if (annotation) dismissAnnotation();
              else void capture("annotate");
            }}><DesktopBrowserAnnotateIcon /></button>
          <button type="button" className="desktop-sidebar-tab-action"
            aria-label="Save screenshot" title="Save screenshot"
            disabled={capturing || optionsOpen || Boolean(saved) || (!annotation && !hasPreview)}
            onClick={() => void capture("save")}><Camera size={16} /></button>
          <ComparePreviewButton id={id} url={url} disabled={captureDisabled || capturing || Boolean(annotation)} />
          <button ref={floatButton} type="button" className="desktop-sidebar-tab-action"
            aria-label="Float preview over chat" title="Float preview over chat"
            disabled={browserPaused || optionsOpen || Boolean(saved)}
            onClick={(event) => {
              workspaceMain.current = event.currentTarget.closest<HTMLElement>(".lc-workspace-main");
              if (workspaceMain.current) onFloat();
            }}><PictureInPicture2 size={16} /></button>
          <div className="desktop-browser-options-anchor" ref={optionsArea}>
            <button ref={optionsButton} type="button" className="desktop-sidebar-tab-action"
              aria-label="Browser options" title="Browser options" disabled={browserPaused || Boolean(saved)} aria-expanded={Boolean(options)} aria-controls={optionsId}
              onClick={() => void toggleOptions()} onKeyDown={(event) => {
                if (event.key === "Escape" && options) {
                  event.stopPropagation();
                  closeOptions();
                }
              }}><EllipsisVertical size={16} /></button>
            {options ? <DesktopBrowserOptions id={optionsId} zoom={page?.zoom ?? defaults.zoom}
              hasAddress={Boolean(url) && !connectionError} hasPreview={hasPreview}
              onClose={closeOptions} onFind={openFind} deviceVisible={Boolean(device)} onToggleDevice={toggleDevice}
              onReload={() => { closeOptions(); send({ operation: "hard-reload", id }); }}
              onDevTools={() => { closeOptions(); send({ operation: "devtools", id }); }}
              onZoom={(percent) => void zoomTo(percent)} /> : null}
          </div>
        </div>
      </form>}
      {device && !floating ? (
        <DesktopBrowserDevice device={device} disabled={browserPaused || Boolean(saved)} linked={linked}
          scalePercent={scalePercent} onScale={setScalePercent} onLinked={setLinked} onDevice={setDevice} onClose={toggleDevice} />
      ) : null}
      {findOpen && !annotation ? <DesktopBrowserFind inputRef={findInput} query={findQuery}
        result={page?.find ?? null} onQuery={setFindQuery} onClose={closeFind}
        onStep={(direction) => { if (findQuery) send({ operation: "find", id, query: findQuery, direction }); }} /> : null}
      {captureMessage ? <p className="desktop-browser-capture-message" role="status">{captureMessage}</p> : null}
      {inputError ? <p className="desktop-sidebar-browser-input-error" role="alert">{inputError}</p> : null}
      <div ref={deviceStage} className="desktop-browser-device-stage" data-device={Boolean(device)}>
        <div className="desktop-browser-device-frame"
          style={device ? { width: Math.max(1, Math.floor(previewScale * device.width)), height: Math.max(1, Math.floor(previewScale * device.height)) } : undefined}>
          <div className="desktop-sidebar-browser-viewport" ref={viewport} aria-busy={page?.loading}>
            {annotation ? (
              <DesktopBrowserAnnotation png={annotation.png} url={annotation.url} onCancel={dismissAnnotation} screenshotRef={annotationScreenshot}
                canAttach={annotation.scope === browserDraft.scope}
                onInspect={(point) => window.desktop.inspectBrowserElement(id, annotation.url, point)}
                onAttach={(context) => {
                  if (annotation.scope !== browserDraft.scope || !browserDraft.add(context)) return false;
                  dismissAnnotation();
                  return true;
                }} />
            ) : connectionError || error ? (
              <div className="desktop-sidebar-browser-error" role="status">
                <p>{error === "crash" ? "This page stopped responding." : "This page could not be loaded."}</p>
                <p>Check the address or make sure the server is running.</p>
                {url && !connectionError ? (
                  <button type="button" onClick={() => send({ operation: "reload", id })}>Reload</button>
                ) : null}
              </div>
            ) : !url ? (
              <div className="desktop-browser-empty">
                <span className="desktop-browser-empty-icon"><Globe2 size={23} strokeWidth={1.5} /></span>
                <p>No preview yet</p>
                <span>{floating ? "Dock the preview to enter a URL." : "Enter a URL above to preview a page."}</span>
              </div>
            ) : saved?.png || options?.png ? (
              <img className="desktop-browser-frozen-preview" src={saved?.png ?? options?.png ?? ""} alt="" />
            ) : null}
            {saved ? (
              <div className="desktop-browser-screenshot-result" aria-label="Saved screenshot" role="group"
                onKeyDown={(event) => {
                  if (event.key === "Escape") { event.stopPropagation(); setSaved(null); }
                }}>
                <div><CircleCheck size={16} /><span role="status">Screenshot saved</span>
                  <button type="button" className="desktop-sidebar-tab-action" aria-label="Dismiss saved screenshot"
                    onClick={() => setSaved(null)}><X size={14} /></button>
                </div>
                <div>
                  <button type="button" onClick={() => {
                    void window.desktop.browser({ operation: "copy-screenshot-path", id }).then(
                      () => setScreenshotStatus("Path copied."), () => setScreenshotStatus("Couldn’t copy the path."),
                    );
                  }}>Copy path</button>
                  <button type="button" onClick={() => {
                    void window.desktop.browser({ operation: "reveal-screenshot", id }).catch(
                      () => setScreenshotStatus("Couldn’t reveal the screenshot."),
                    );
                  }}>{navigator.platform.startsWith("Mac") ? "Reveal in Finder" : "Show in folder"}</button>
                  <button type="button" className="desktop-browser-attach"
                    disabled={!browserImageDraft || saved.scope !== browserDraft.scope || attaching}
                    title={!browserImageDraft ? "Open a chat that accepts image attachments." : undefined}
                    onClick={() => void attachScreenshot()}>Attach to chat</button>
                </div>
                {screenshotStatus ? <p role="status">{screenshotStatus}</p> : null}
              </div>
            ) : null}
          </div>
          {device && !floating && !browserPaused && !saved && !optionsOpen ? (
            <DesktopBrowserResizeHandles device={device} scale={previewScale} linked={linked} onDevice={setDevice} />
          ) : null}
        </div>
      </div>
    </div>
  );

  if (!floating || !workspaceMain.current) return browser;
  return (
    <>
      {active ? <div className="desktop-browser-empty">
        <p>Preview is floating over chat</p>
        <button type="button" className="desktop-sidebar-tab-action" onClick={onDock}>Dock here</button>
      </div> : null}
      {createPortal(
        <section className="desktop-floating-browser" aria-label="Floating Browser preview">{browser}</section>,
        workspaceMain.current,
      )}
    </>
  );
}
