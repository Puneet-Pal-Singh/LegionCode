import { Check, ChevronDown, Layers, Plus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { AXIS_PROVIDER_ID, type ProviderRegistryEntry } from "@repo/shared-types";
import { LegionCodeMark } from "../LegionCodeMark.js";
import { ProviderIcon } from "./ProviderIcon.js";

interface SourceMenuProps {
  sources: readonly ProviderRegistryEntry[];
  active: boolean;
  selected?: string;
  disabled: boolean;
  buttonClass: string;
  onBrowse: (provider: string | null) => void;
  onConnect: () => void;
}

// This menu filters LegionCode's inventory. Only choosing a model changes
// the running harness or its credential selection.
export function LegionCodeSources({
  sources, active, selected, disabled, buttonClass, onBrowse, onConnect,
}: SourceMenuProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const current = sources.find(entry => entry.providerId === selected);

  useEffect(() => {
    if (!open) return;
    const panel = menu.current;
    (panel?.querySelector<HTMLButtonElement>('[aria-checked="true"]') ??
      panel?.querySelector("button"))?.focus({ preventScroll: true });
    function dismiss(event: Event) {
      const target = event.target;
      if (target instanceof Node && !panel?.contains(target) && !trigger.current?.contains(target))
        setOpen(false);
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, [open]);

  function choose(provider: string | null) {
    setOpen(false);
    trigger.current?.focus();
    onBrowse(provider);
  }

  return <>
    <button type="button" ref={trigger} className={buttonClass}
      aria-label="LegionCode providers" title={active && current ? "LegionCode · " + current.displayName : "LegionCode providers"}
      aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-pressed={active} disabled={disabled} onClick={() => setOpen(!open)}
      onKeyDown={event => {
        if (event.key === "ArrowDown" || event.key === "ArrowRight") {
          event.preventDefault();
          setOpen(true);
        }
      }}>
      <LegionCodeMark className="size-5" />
      <ChevronDown className="absolute bottom-0 right-0" size={10} aria-hidden />
    </button>
    {open && <div role="menu" id={id} ref={menu} aria-label="LegionCode providers"
      className="lc-source-menu lc-provider-glass" onKeyDown={event => {
        if (event.key === "Escape" || event.key === "ArrowLeft") {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
          return;
        }
        const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        const items = Array.from(event.currentTarget.querySelectorAll("button"));
        const index = items.indexOf(event.target as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
          : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      }}>
      <div className="lc-source-heading">LegionCode</div>
      {(sources.length > 0 || !active) && <button type="button" role="menuitemradio" aria-checked={active && !current}
        className="ui-popover-item gap-2" onClick={() => choose(null)}>
        <Layers size={15} /> All providers
        {active && !current && <Check size={14} className="ml-auto" />}
      </button>}
      {sources.map(({ providerId, displayName }) => {
        const checked = active && selected === providerId;
        return <button key={providerId} type="button" role="menuitemradio" aria-checked={checked}
          className="ui-popover-item gap-2" onClick={() => choose(providerId)}>
          <ProviderIcon providerId={providerId} className="size-5!" />
          <span className="min-w-0 flex-1 truncate">{displayName}</span>
          {providerId !== AXIS_PROVIDER_ID && <small className="lc-key-badge">API key</small>}
          {checked && <Check size={14} />}
        </button>;
      })}
      {!sources.length && <p className="px-3 pb-2 text-zinc-400">Connect a provider to use its models with LegionCode.</p>}
      <div className="mt-1 border-t border-white/10 pt-1">
        <button type="button" role="menuitem" className="ui-popover-item gap-2" onClick={onConnect}>
          <Plus size={15} /> Connect provider
        </button>
      </div>
    </div>}
  </>;
}
