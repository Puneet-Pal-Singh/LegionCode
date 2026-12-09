import { ArrowLeft, ArrowRight, RotateCw } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { browserAddress, type BrowserCommand, type BrowserEvent } from "../../shared/desktop-browser";

type ViewBounds = Extract<BrowserCommand, { operation: "layout" }>["bounds"];

function visibleBrowserBounds(viewport: HTMLElement): ViewBounds {
  const area = viewport.getBoundingClientRect();
  const x = Math.max(area.left, 0);
  const y = Math.max(area.top, 0);
  const right = Math.min(area.right, window.innerWidth);
  const bottom = Math.min(area.bottom, window.innerHeight);
  if (right <= x || bottom <= y) return null;

  // A native guest is drawn above the renderer, so yield its rectangle to open menus and dialogs.
  const overlays = document.querySelectorAll<HTMLElement>(
    '[role="dialog"], [role="menu"], .ui-overlay, .lc-picker-backdrop, .lc-workspace-sidebar-backdrop',
  );
  for (const overlay of overlays) {
    if (overlay.contains(viewport) || !overlay.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const rect = overlay.getBoundingClientRect();
    if (rect.left < right && rect.right > x && rect.top < bottom && rect.bottom > y) return null;
  }
  return { x, y, width: right - x, height: bottom - y };
}

export function DesktopBrowserPanel({
  id, initialUrl, active, onTitle,
}: {
  id: string;
  initialUrl?: string;
  active: boolean;
  onTitle: (id: string, title: string) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<BrowserEvent | null>(null);
  const [edit, setEdit] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState(false);

  useLayoutEffect(() => {
    let mounting = true;
    const unsubscribe = window.desktop.onBrowserEvent((event) => {
      if (event.id !== id) return;
      setPage(event);
      onTitle(id, event.title.trim() || (event.url ? new URL(event.url).hostname : "Browser"));
    });
    void window.desktop.browser({ operation: "open", id, url: initialUrl }).catch(() => {
      if (mounting) setConnectionError(true);
    });
    return () => {
      mounting = false;
      unsubscribe();
      void window.desktop.browser({ operation: "close", id }).catch(() => {});
    };
  }, [id, initialUrl, onTitle]);

  useEffect(() => {
    const element = viewport.current;
    if (!active || !element) return;
    let request = 0;
    let previous = "";
    const sync = () => {
      cancelAnimationFrame(request);
      request = requestAnimationFrame(() => {
        const bounds = visibleBrowserBounds(element);
        const key = JSON.stringify(bounds);
        if (key === previous) return;
        previous = key;
        void window.desktop.browser({ operation: "layout", id, bounds }).catch(() => {});
      });
    };
    const resize = new ResizeObserver(sync);
    const overlays = new MutationObserver(sync);
    resize.observe(element);
    overlays.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["hidden", "open", "style", "class", "aria-hidden", "aria-modal", "data-state"],
    });
    window.addEventListener("resize", sync);
    window.addEventListener("scroll", sync, true);
    sync();
    return () => {
      cancelAnimationFrame(request);
      resize.disconnect();
      overlays.disconnect();
      window.removeEventListener("resize", sync);
      window.removeEventListener("scroll", sync, true);
      void window.desktop.browser({ operation: "layout", id, bounds: null }).catch(() => {});
    };
  }, [active, id]);

  const send = (command: BrowserCommand) => {
    void window.desktop.browser(command).catch(() => setConnectionError(true));
  };
  const error = page?.error;
  const url = page?.url ?? initialUrl ?? "";
  return (
    <div className="desktop-sidebar-browser">
      <form className="desktop-sidebar-browser-toolbar" onSubmit={(event) => {
        event.preventDefault();
        const requested = browserAddress(edit ?? url);
        if (!requested) {
          setInputError("Enter an HTTP or HTTPS address.");
          return;
        }
        setInputError(null);
        setEdit(null);
        send({ operation: "navigate", id, url: requested });
      }}>
        <div className="desktop-sidebar-browser-history">
          <button type="button" aria-label="Go back" title="Go back" disabled={!page?.canGoBack}
            className="desktop-sidebar-tab-action" onClick={() => send({ operation: "back", id })}>
            <ArrowLeft size={14} />
          </button>
          <button type="button" aria-label="Go forward" title="Go forward" disabled={!page?.canGoForward}
            className="desktop-sidebar-tab-action" onClick={() => send({ operation: "forward", id })}>
            <ArrowRight size={14} />
          </button>
          <button type="button" aria-label="Reload page" title="Reload page" disabled={!url}
            className="desktop-sidebar-tab-action" onClick={() => send({ operation: "reload", id })}>
            <RotateCw size={14} />
          </button>
        </div>
        <input aria-label="Browser address" placeholder="Enter a URL" value={edit ?? url} type="text"
          inputMode="url" autoCapitalize="off" autoComplete="off" spellCheck={false}
          aria-invalid={Boolean(inputError)}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => { setEdit(event.target.value); setInputError(null); }} />
      </form>
      {inputError ? <p className="desktop-sidebar-browser-input-error" role="alert">{inputError}</p> : null}
      <div className="desktop-sidebar-browser-viewport" ref={viewport} aria-busy={page?.loading}>
        {connectionError || error ? (
          <div className="desktop-sidebar-browser-error" role="status">
            <p>{error === "crash" ? "This page stopped responding." : "This page could not be loaded."}</p>
            <p>Check the address or make sure the server is running.</p>
            {url && !connectionError ? (
              <button type="button" onClick={() => send({ operation: "reload", id })}>Reload</button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
