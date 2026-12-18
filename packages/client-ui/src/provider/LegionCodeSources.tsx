import { ChevronDown } from "lucide-react";
import { useId, useRef, useState } from "react";
import { AXIS_PROVIDER_ID, type ProviderRegistryEntry } from "@repo/shared-types";
import { LegionCodeMark } from "../LegionCodeMark.js";
import { ProviderIcon } from "./ProviderIcon.js";

interface SourceGroupProps {
  sources: readonly ProviderRegistryEntry[];
  active: boolean;
  selected?: string;
  disabled: boolean;
  buttonClass: string;
  onBrowse: (provider: string | null) => void;
}

// Browsing only filters the model list. Credentials change on model selection.
export function LegionCodeSources({
  sources, active, selected, disabled, buttonClass, onBrowse,
}: SourceGroupProps) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const providers = sources.filter(entry => entry.providerId !== AXIS_PROVIDER_ID);
  const current = providers.find(entry => entry.providerId === selected);
  const open = expanded && active && providers.length > 0;

  function collapse() {
    setExpanded(false);
    trigger.current?.focus();
    if (current) onBrowse(null);
  }

  return <div className="lc-source-group flex shrink-0 items-center gap-1 rounded-xl @[30rem]:flex-col"
    data-expanded={open} onKeyDown={event => {
      if (disabled) return;
      const parent = event.target === trigger.current;
      if (open && event.key === "ArrowLeft") {
        event.preventDefault();
        collapse();
      } else if (parent && providers.length && (event.key === "ArrowRight" || event.key === "ArrowDown")) {
        event.preventDefault();
        if (!active) onBrowse(null);
        setExpanded(true);
        const group = event.currentTarget;
        requestAnimationFrame(() => group.querySelector<HTMLButtonElement>('[role="group"] button')?.focus());
      } else if (!parent && ["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
        const index = buttons.indexOf(event.target as HTMLButtonElement);
        const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
          : index + (event.key === "ArrowDown" ? 1 : -1);
        buttons[next]?.focus();
      }
    }}>
    <button type="button" ref={trigger} className={buttonClass}
      aria-label="LegionCode providers" title={open ? "Collapse providers" : active && current ? "LegionCode · " + current.displayName : "LegionCode providers"}
      aria-expanded={providers.length ? open : undefined} aria-controls={open ? id : undefined}
      aria-pressed={active && !(open && current)} disabled={disabled}
      onClick={() => {
        if (open) return collapse();
        if (!active || !providers.length) onBrowse(null);
        setExpanded(providers.length > 0);
      }}>
      <LegionCodeMark className={providers.length ? "size-5 -translate-y-0.5" : "size-5"} />
      {providers.length > 0 && <ChevronDown className="lc-source-chevron" size={10} aria-hidden />}
    </button>
    {open && <div id={id} role="group" aria-label="Connected providers" className="flex gap-1 @[30rem]:flex-col">
      {providers.map(({ providerId, displayName }) => {
        const checked = selected === providerId;
        return <button key={providerId} type="button" className={buttonClass}
          title={displayName} aria-label={displayName} aria-pressed={checked} disabled={disabled}
          onClick={() => onBrowse(checked ? null : providerId)}>
          <ProviderIcon providerId={providerId} className="size-5!" />
        </button>;
      })}
    </div>}
  </div>;
}
