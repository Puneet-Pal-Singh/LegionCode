import { CloudLauncherInspection } from "./CloudInspection.js";
import { Ellipsis, FileDiff, FolderOpen, Globe2, Pin, PinOff, Plus, RotateCcw, Search, Settings, SquareTerminal, X } from "lucide-react";
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";

const tools = [
  { id: "browser", title: "Browser", Icon: Globe2 },
  { id: "terminal", title: "Terminal", Icon: SquareTerminal },
  { id: "files", title: "Files", Icon: FolderOpen },
  { id: "changes", title: "Changes", Icon: FileDiff },
] as const;

export type LauncherActions = Partial<Record<(typeof tools)[number]["id"], () => void>>;
export type LauncherBrowser = { isAddress(input: string): boolean; open(input: string): boolean };
type Page = { id: string; title: string; url: string };
type Shortcuts = { scope: string; hidden: string[]; pages: Page[] };

// A launcher tab is replaced on use. Keep shortcuts on its owning panel so a
// new tab can reuse them without writing private page URLs to browser storage.
export function useLauncherShortcuts(scope: string) {
  const [saved, update] = useState<Shortcuts>({ scope, hidden: [], pages: [] });
  if (scope !== saved.scope) update({ scope, hidden: [], pages: [] });
  return { saved, update };
}

export function launcherPageAddress(input: string) {
  if (!/^https?:\/\/[^/\s]/iu.test(input) || /[\s\\]/u.test(input)) return null;
  try {
    const url = new URL(input);
    if (url.username || url.password || url.href.length > 4096) return null;
    return url.href;
  } catch {
    return null;
  }
}

interface LauncherProps {
  visible: boolean;
  shortcuts: ReturnType<typeof useLauncherShortcuts>;
  actions: LauncherActions;
  browser?: LauncherBrowser;
  onSearchFiles?: (query: string) => void;
  environment?: { opening: boolean; open: () => Promise<void> };
  children: ReactNode;
}

export function WorkspaceLauncher({ visible, shortcuts, actions, browser, onSearchFiles, environment, children }: LauncherProps) {
  const search = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState(false);
  const prompt = onSearchFiles && browser ? "Search files or enter a URL" : browser ? "Enter a URL" : "Search workspace files";
  const launch = (url: string) => setInvalid(!browser?.open(url));
  const items = [
    ...tools.map(({ id, title, Icon }) => ({
      id, title, Icon, disabled: !actions[id] && !(id === "browser" && browser),
      open: () => {
        const input = search.current?.value.trim();
        if (id === "browser" && browser && input) launch(input);
        else if (id === "browser" && browser && !actions.browser) search.current?.focus();
        else actions[id]?.();
      },
    })),
    ...(environment ? [{ id: "environment", title: "Cloud environment", Icon: Settings,
      disabled: environment.opening, open: environment.open }] : []),
    ...shortcuts.saved.pages.map(({ id, title, url }) => ({
      id, title, Icon: Globe2, disabled: !browser, open: () => launch(url),
    })),
  ];
  const pinned = items.filter(item => !shortcuts.saved.hidden.includes(item.id));

  return <div className="lc-sidebar-launcher">
    <form className="lc-sidebar-search" onSubmit={event => {
      event.preventDefault();
      const value = search.current?.value.trim() ?? "";
      if (browser && (browser.isAddress(value) || !onSearchFiles)) {
        if (value) launch(value);
      } else onSearchFiles?.(value);
    }}>
      <Search size={17} strokeWidth={1.65} aria-hidden="true" />
      <input ref={search} type="search" disabled={!onSearchFiles && !browser}
        aria-label={prompt} aria-invalid={invalid} onChange={() => setInvalid(false)} placeholder={prompt} />
    </form>
    {invalid && <p role="alert">Enter an HTTP or HTTPS address.</p>}
    <section aria-label="Workspace shortcuts">
      <div className="lc-launcher-heading">
        <h3>Open</h3>
        {visible && <ShortcutPicker shortcuts={shortcuts} items={items} browser={browser} />}
      </div>
      <div className="lc-sidebar-tools">
        {pinned.map(({ id, title, Icon, disabled, open }) =>
          <button key={id} type="button" disabled={disabled} onClick={open}
            title={disabled ? title + " is unavailable" : title}>
            <Icon size={20} strokeWidth={1.65} aria-hidden="true" />
            <span>{title}</span>
          </button>)}
      </div>
      {!pinned.length && <p className="lc-launcher-empty">Use Customize shortcuts to pin a tool or page.</p>}
    </section>
    {visible && <CloudLauncherInspection />}
    {children}
  </div>;
}

function ShortcutPicker({ shortcuts: { saved, update }, items, browser }: Pick<LauncherProps, "shortcuts" | "browser"> & {
  items: { id: string; title: string; Icon: typeof Globe2 }[];
}) {
  const [view, setView] = useState<"customize" | "add" | null>(null);
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const inside = useMemo(() => [panel], []);
  const id = useId();
  const dismiss = useCallback(() => { setView(null); setError(""); }, []);
  function close() {
    dismiss();
    trigger.current?.focus();
  }
  const style = useViewportPopoverPosition(Boolean(view), trigger, panel, {
    align: "auto", placement: "auto", preferredWidth: 268, minWidth: 240, gap: 6,
  });
  useOutsideDismiss(trigger, Boolean(view), dismiss, { additionalRefs: inside, escapeFocusRef: trigger });
  useLayoutEffect(() => {
    if (view && style.visibility === "visible")
      panel.current?.querySelector<HTMLElement>("input,button:enabled")?.focus({ preventScroll: true });
  }, [view, style.visibility]);

  return <>
    <button type="button" className="lc-sidebar-tab-action" aria-label="Customize shortcuts" title="Customize shortcuts"
      ref={trigger} aria-controls={view ? id : undefined} aria-haspopup="dialog" aria-expanded={Boolean(view)}
      onClick={() => view ? dismiss() : setView("customize")}><Ellipsis size={17} aria-hidden="true" /></button>
    {view && createPortal(<div id={id} ref={panel} role="dialog" aria-labelledby={id + "-title"}
      className="lc-launcher-picker lc-dialog-popover" style={style}
      onKeyDown={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}>
      <h4 id={id + "-title"}>{view === "add" ? "Add page" : "Customize shortcuts"}</h4>
      {view === "customize" ? <>
        {items.map(({ id: key, title, Icon }) => {
          const pinned = !saved.hidden.includes(key);
          const label = (pinned ? "Unpin " : "Pin ") + title;
          const PinIcon = pinned ? Pin : PinOff;
          return <div key={key} className="lc-launcher-choice">
            <button type="button" aria-label={label} title={label} aria-pressed={pinned}
              onClick={() => update({ ...saved, hidden: pinned
                ? [...saved.hidden, key] : saved.hidden.filter(item => item !== key) })}>
              <Icon size={16} /><span>{title}</span><PinIcon size={14} />
            </button>
            {saved.pages.some(page => page.id === key) &&
              <button type="button" title="Remove page" aria-label={"Remove " + title} onClick={() => {
                update({ ...saved, pages: saved.pages.filter(page => page.id !== key),
                  hidden: saved.hidden.filter(item => item !== key) });
              }}><X size={14} /></button>}
          </div>;
        })}
        <hr />
        {browser && <button type="button" onClick={() => setView("add")}><Plus size={16} />Add page</button>}
        <button type="button" disabled={!saved.hidden.length && !saved.pages.length} onClick={() => {
          update({ ...saved, pages: [], hidden: [] });
          close();
        }}><RotateCcw size={15} />Reset shortcuts</button>
      </> : <form autoComplete="off" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const title = String(fields.get("name") ?? "").trim();
        const url = launcherPageAddress(String(fields.get("url") ?? "").trim());
        if (!title) return setError("Enter a name for the shortcut.");
        if (!url || !browser?.isAddress(url)) return setError("Enter an HTTP or HTTPS URL without a username or password.");
        if (items.some(item => item.title.toLowerCase() === title.toLowerCase()))
          return setError("Choose a different shortcut name.");
        update({ ...saved, pages: [...saved.pages, { title, url, id: crypto.randomUUID() }] });
        close();
      }}>
        <label>Name<input className="lc-dialog-control" name="name" maxLength={48} required /></label>
        <label>URL<input className="lc-dialog-control" name="url" inputMode="url" maxLength={4096} placeholder="https://" required spellCheck={false} /></label>
        <p>Saved in this panel until you leave the workspace or reload.</p>
        {error && <p role="alert">{error}</p>}
        <div>
          <button type="button" className="lc-dialog-button" onClick={() => { setView("customize"); setError(""); }}>Cancel</button>
          <button type="submit" className="lc-dialog-primary" disabled={!browser}>Add page</button>
        </div>
      </form>}
    </div>, document.body)}
  </>;
}
