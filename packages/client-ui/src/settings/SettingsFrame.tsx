import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronDown, RotateCcw, Search, X } from "lucide-react";
import { useModalFocus } from "../hooks/modal-focus.js";
import { availablePreference, groups, navigation, sections, type SettingsSection } from "./settingsCatalog.js";
import { restoreDevicePreferences } from "./devicePreferences.js";

interface FrameProps {
  active: SettingsSection;
  onSelect: (section: SettingsSection) => void;
  onClose: () => void;
  available: (section: SettingsSection) => boolean;
  view: string;
  onRestoreBrowser?: () => void;
  children: ReactNode;
}

type Result = { section: SettingsSection; label: string; id?: string };

function findSettings(query: string, available: FrameProps["available"]) {
  const words = query.trim().toLowerCase().split(/\s+/);
  const matches = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  const results: Result[] = [];
  for (const { items } of navigation) {
    for (const section of items.filter(available)) {
      const { title, terms } = sections[section];
      const hostTerms = section === "mcp"
        ? available("skills") ? "gateway installed discover activity import stdio environment variables headers /mcp /prompts /webmcp" : "browser streamable https cors"
        : section === "shortcuts" && available("skills") ? "slash commands /skill: $ /mcp /prompts /webmcp" : "";
      if (matches([title, terms, hostTerms].join(" "))) results.push({ section, label: title });
      if (section === "account" && matches("Delete account permanently advanced settings")) {
        results.push({ section, label: "Delete account", id: "delete-account" });
      }
      for (const group of groups.filter((item) => item.section === section)) {
        for (const row of group.rows) {
          if (!availablePreference(row, available("browser"))) continue;
          const text = [title, group.title, row.label, row.description, ...Object.values(row.options ?? {})].join(" ");
          if (matches(text)) results.push({ section, id: row.id, label: row.label });
        }
      }
    }
  }
  return results;
}

export function SettingsFrame({ active, onSelect, onClose, available, view, onRestoreBrowser, children }: FrameProps) {
  const modal = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLElement>(null);
  const reset = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");
  const titleOf = (section: SettingsSection) => section === "git" && !available("terminal") ? "Git" : sections[section].title;
  const searching = Boolean(query.trim());
  const results = searching ? findSettings(query, available) : [];
  useModalFocus({ isOpen: true, modalRef: modal, initialFocusRef: search, onClose });
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
    if (document.activeElement === document.body && modal.current?.isConnected) {
      body.current?.focus({ preventScroll: true });
    }
    setQuery("");
  }, [active, view]);
  useEffect(() => {
    const failed = () => setMessage("Storage is unavailable. Changes only apply in this window.");
    window.addEventListener("legioncode:preference-save-failed", failed);
    return () => window.removeEventListener("legioncode:preference-save-failed", failed);
  }, []);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(""), 4500);
    return () => window.clearTimeout(timer);
  }, [message]);

  function navigate(section: SettingsSection, id?: string) {
    onSelect(section);
    setQuery("");
    if (body.current) body.current.scrollTop = 0;
    if (!searching && !id && !body.current?.contains(document.activeElement)) return;
    window.requestAnimationFrame(() => {
      const row = id ? body.current?.querySelector<HTMLElement>(`[data-setting="${id}"]`) : null;
      const disclosure = row?.closest("details");
      if (disclosure) disclosure.open = true;
      row?.scrollIntoView({ block: "center" });
      const control = row?.querySelector<HTMLElement>('button[aria-pressed="true"], select, button:not([aria-pressed])');
      (control ?? body.current)?.focus({ preventScroll: true });
    });
  }

  return <div className="lc-settings-backdrop" onClick={(event) => event.stopPropagation()}>
    <div ref={modal} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="settings-dialog-title"
      className="lc-settings" onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.defaultPrevented || event.currentTarget.querySelector('dialog:modal')) return;
        if (event.key === "Escape" && query) {
          event.preventDefault();
          setQuery("");
          search.current?.focus();
        } else if (!event.altKey && (
          ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") ||
          (event.key === "/" && !event.metaKey && !event.ctrlKey &&
            !(event.target as HTMLElement).closest("input, textarea, select, [contenteditable]"))
        )) {
          event.preventDefault();
          search.current?.focus();
          search.current?.select();
        }
      }}>
      <aside className="lc-settings-sidebar">
        <button type="button" className="lc-settings-back" onClick={onClose}
          aria-label="Back to workspace from Settings" title="Back to workspace (Esc)">
          <ArrowLeft size={16} aria-hidden /> Settings
        </button>
        <div className="lc-settings-search" title="Search settings (/ or Ctrl/⌘ F)">
          <Search size={16} aria-hidden />
          <input ref={search} aria-label="Search settings" placeholder="Search settings" value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "/" && !query) {
                event.preventDefault();
              } else if (event.key === "Enter" && results[0]) {
                event.preventDefault();
                navigate(results[0].section, results[0].id);
              } else if (event.key === "ArrowDown") {
                event.preventDefault();
                modal.current?.querySelector<HTMLButtonElement>("nav button")?.focus();
              }
            }} />
          {query ? <button type="button" aria-label="Clear search" onClick={() => {
            setQuery(""); search.current?.focus();
          }}><X size={15} /></button> : <kbd>/</kbd>}
        </div>
        <nav aria-label="Settings sections" data-searching={searching} onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
          const index = buttons.indexOf(event.target as HTMLButtonElement);
          const next = buttons[index + (event.key === "ArrowDown" ? 1 : -1)];
          (next ?? search.current)?.focus();
        }}>
          {searching ? <div>
            <p role="status">{results.length ? `${results.length} result${results.length === 1 ? "" : "s"}` : "No settings found"}</p>
            {results.map(({ section, id, label }) => {
              const Icon = sections[section].icon;
              return <button type="button" key={id ?? section} onClick={() => navigate(section, id)}>
                <Icon size={16} aria-hidden /><span>{label}{id && <small>{titleOf(section)}</small>}</span>
              </button>;
            })}
          </div> : navigation.filter(group => group.items.some(available)).map(({ title, items }) => <div key={title}>
            <p>{title}</p>
            {items.filter(available).map((section) => {
              const Icon = sections[section].icon;
              return <button key={section} type="button" aria-current={active === section ? "page" : undefined}
                onClick={() => navigate(section)}>
                <Icon size={16} aria-hidden />{titleOf(section)}
              </button>;
            })}
          </div>)}
        </nav>
      </aside>
      <div className="lc-settings-main">
        <header className="lc-settings-header">
          <h2 id="settings-dialog-title"><span>Settings</span><span aria-hidden>/</span>{titleOf(active)}</h2>
          <div className="lc-settings-mobile">
            <select aria-label="Settings section" value={active} onChange={(event) => navigate(event.currentTarget.value as SettingsSection)}>
              {navigation.filter(group => group.items.some(available)).map(({ title, items }) => <optgroup key={title} label={title}>
                {items.filter(available).map((key) => <option key={key} value={key}>{titleOf(key)}</option>)}
              </optgroup>)}
            </select><ChevronDown size={14} />
          </div>
          {active !== "account" && <button type="button" aria-label="Restore device defaults" title="Restore device defaults"
            onClick={() => reset.current?.showModal()}><RotateCcw size={14} /><span>Restore device defaults</span></button>}
          <button type="button" aria-label="Close settings" title="Close settings (Esc)" onClick={onClose}><X size={18} /></button>
        </header>
        <section className="lc-settings-scroll" ref={body} tabIndex={-1} aria-label={titleOf(active)}>
          <div className="lc-settings-content">{children}</div>
        </section>
        {message && <div className="lc-settings-status" role="status">{message}</div>}
      </div>
      <dialog ref={reset} aria-labelledby="lc-restore-title" className="lc-dialog-surface lc-restore-dialog">
        <h3 id="lc-restore-title">Restore device defaults?</h3>
        <p>Reset preferences for the sidebar, appearance, chat, notifications and review on this device.
          {onRestoreBrowser && " This includes startup, browser and terminal defaults."}
          {available("git") && " Git defaults will also reset."} Cloud and handoff preferences on this device will reset. Your chats, accounts, projects and models stay unchanged.</p>
        <div>
          <button type="button" className="lc-dialog-button" onClick={() => reset.current?.close()}>Cancel</button>
          <button type="button" className="lc-dialog-primary" onClick={() => {
            reset.current?.close();
            setMessage("Device defaults restored");
            restoreDevicePreferences();
            try {
              onRestoreBrowser?.();
            } catch {
              setMessage("Browser defaults couldn’t be saved.");
            }
          }}>Restore defaults</button>
        </div>
      </dialog>
    </div>
  </div>;
}
