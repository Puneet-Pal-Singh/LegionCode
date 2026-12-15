import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowUpRight, BookOpen, ChevronRight, ChevronUp, LifeBuoy, LogOut, MessageSquare, Settings, ShieldCheck } from "lucide-react";
import { useAppAccount } from "./AccountProvider.js";
import type { SettingsSection } from "../settings/settingsCatalog.js";

const supportWidth = 192;

export function AccountMenu({ openSettings }: { openSettings(section: SettingsSection): void }) {
  const account = useAppAccount();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const help = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [support, setSupport] = useState(false);
  const [position, setPosition] = useState({ left: 0, bottom: 0, width: 0 });
  function dismiss() {
    setOpen(false);
    setSupport(false);
    trigger.current?.focus();
  }
  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    const rect = trigger.current.getBoundingClientRect();
    const width = Math.min(rect.width, window.innerWidth - 24);
    setPosition({ width, left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
      bottom: Math.max(12, Math.min(window.innerHeight - rect.top + 14, window.innerHeight - 240)) });
    panel.current?.querySelector("button")?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (trigger.current?.contains(event.target as Node) || panel.current?.contains(event.target as Node)) return;
      setOpen(false);
      setSupport(false);
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    window.addEventListener("resize", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      window.removeEventListener("resize", dismiss);
    };
  }, [open]);

  if (!account) return null;
  const { user, offline } = account;
  // Google can supply an email as the login when the profile has no name.
  const name = [user.name?.trim(), user.login.trim()].find(value => value && !value.includes("@")) || "Account";
  const initials = name.split(/\s+/).slice(0, 2).map(word => word[0]).join("").toUpperCase();
  const avatar = <span aria-hidden="true" className="lc-account-avatar">{initials}</span>;
  const choose = (section: SettingsSection) => { dismiss(); openSettings(section); };
  const inline = position.left + position.width + supportWidth + 12 > window.innerWidth || window.innerHeight <= 460;
  return <>
    <button ref={trigger} type="button" className="lc-account-trigger" aria-expanded={open} aria-haspopup="menu"
      onClick={() => open ? dismiss() : setOpen(true)}>
      {avatar}<span>{name}{offline && <small>Offline · Local only</small>}</span><ChevronUp size={13} />
    </button>
    {open && createPortal(<div ref={panel} className="lc-account-menu" role="menu" aria-label="Account menu"
      style={position} onKeyDown={event => {
        const key = event.key;
        if (key === "Escape" || key === "ArrowLeft") {
          event.preventDefault(); event.stopPropagation();
          if (support) { setSupport(false); help.current?.focus(); } else dismiss();
        } else if (key === "ArrowRight" && event.target === help.current) {
          setSupport(true);
          requestAnimationFrame(() => panel.current?.querySelector<HTMLAnchorElement>("a")?.focus());
        } else if (key === "ArrowDown" || key === "ArrowUp") {
          event.preventDefault();
          const items = Array.from(panel.current!.querySelectorAll<HTMLElement>('[role="menuitem"]'));
          const next = items.indexOf(document.activeElement as HTMLElement) + (key === "ArrowDown" ? 1 : -1);
          items[(next + items.length) % items.length]?.focus();
        }
      }}>
      <button role="menuitem" className="lc-account-profile" onPointerEnter={() => setSupport(false)} onClick={() => choose("account")}>
        {avatar}<span>{name}<small>Personal account</small></span><ChevronRight />
      </button>
      <hr />
      <button role="menuitem" onPointerEnter={() => setSupport(false)} onClick={() => choose("general")}>
        <Settings />Settings
      </button>
      <button ref={help} role="menuitem" aria-expanded={support} aria-haspopup="menu"
        onPointerEnter={event => { if (event.pointerType === "mouse") setSupport(true); }}
        onClick={() => setSupport(true)}><LifeBuoy />Support<ChevronRight /></button>
      {support && <div className={"lc-account-support" + (inline ? " inline-panel" : "")} role="menu" aria-label="Support"
        style={inline ? undefined : { width: supportWidth }}>
        <a role="menuitem" target="_blank" rel="noreferrer" href="https://github.com/Puneet-Pal-Singh/LegionCode/releases">
          <ArrowUpRight />What’s new</a>
        <a role="menuitem" target="_blank" rel="noreferrer" href="https://legioncode.dev/docs/"><BookOpen />Documentation</a>
        <a role="menuitem" target="_blank" rel="noreferrer" href="https://github.com/Puneet-Pal-Singh/LegionCode/issues">
          <MessageSquare />Report an issue</a>
        <button role="menuitem" onClick={() => choose("privacy")}><ShieldCheck />Privacy</button>
      </div>}
      <hr />
      <button role="menuitem" className="lc-account-exit" onPointerEnter={() => setSupport(false)}
        onClick={() => { dismiss(); account.requestLogout(); }}><LogOut />Log out</button>
    </div>, document.body)}
  </>;
}
