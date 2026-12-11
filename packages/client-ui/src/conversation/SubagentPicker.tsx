import { Check, ChevronDown, Compass, GitFork, ListTree, ScanSearch, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { LOCAL_SUBAGENT_ROLES, parseLocalSubagents, type LocalSubagentRole } from "@repo/platform-protocol";
import { createPortal } from "react-dom";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";
import { cn } from "../classnames.js";

const marks = {
  explore: { icon: Compass, color: "bg-sky-400/10 text-sky-300" },
  review: { icon: ScanSearch, color: "bg-amber-400/10 text-amber-300" },
  plan: { icon: ListTree, color: "bg-emerald-400/10 text-emerald-300" },
};
const roles = Object.keys(LOCAL_SUBAGENT_ROLES) as LocalSubagentRole[];

export function SubagentMark({ name }: { name: string }) {
  const role = roles.find((key) => LOCAL_SUBAGENT_ROLES[key].name === name);
  const { icon: Icon, color } = role ? marks[role] : { icon: GitFork, color: "bg-zinc-800 text-zinc-300" };
  return <span aria-hidden className={cn("grid size-7 shrink-0 place-items-center rounded-lg", color)}><Icon size={16} /></span>;
}

export interface SubagentPickerOptions {
  available: boolean;
  setupLabel: "Choose model" | "Connect";
  switchToPlan?: () => void;
  openSettings: () => void;
}

export function SubagentPicker({ input, disabled, update, focusComposer, available, switchToPlan, setupLabel, openSettings }: SubagentPickerOptions & {
  input: string; disabled: boolean; update: (value: string) => void; focusComposer: () => void;
}) {
  const [open, setOpen] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const menu = useRef<HTMLDivElement>(null);
  const position = useViewportPopoverPosition(open && !disabled, container, menu, {
    align: "start", placement: "above",
  });
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);
  useEffect(() => {
    if (open && position.visibility === "visible")
      menu.current?.querySelector<HTMLButtonElement>("button[aria-pressed]")?.focus({ preventScroll: true });
  }, [open, position.visibility]);
  const { roles: selected, task } = parseLocalSubagents(input);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!container.current?.contains(event.target as Node) && !menu.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  function toggle(role: LocalSubagentRole) {
    const next = selected.includes(role) ? selected.filter((item) => item !== role) : [...selected, role];
    update(next.map((item) => `@${item} `).join("") + task);
  }
  return (
    <div ref={container} className="shrink-0" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget) && !menu.current?.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={(event) => {
      if (event.key === "Escape" && open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }
    }}>
      <button type="button" ref={trigger} disabled={disabled} aria-expanded={open} aria-controls={open ? panel : undefined}
        className={cn("inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs transition-colors hover:bg-white/10 focus-visible:outline-2 disabled:opacity-50",
          selected.length ? "bg-emerald-400/10 text-emerald-300" : "text-zinc-300")}
        onClick={() => setOpen(!open)}>
        <GitFork size={15} className="rotate-180" /> Subagents
        {selected.length ? <span className="font-mono">{selected.length}</span> : <ChevronDown size={12} className="text-zinc-500" />}
      </button>
      {open && !disabled ? createPortal(
        <div ref={menu} id={panel} style={position} role="group" aria-label="Choose subagents"
          className="ui-surface-popover fixed z-50 w-[min(23rem,calc(100vw-1.5rem))] overflow-y-auto p-1.5 text-left">
          <div className="flex items-center justify-between px-2.5 py-2">
            <span className="text-sm font-medium text-zinc-100">Subagents</span>
            <button type="button" aria-label="Close subagent picker" onClick={() => { setOpen(false); trigger.current?.focus(); }}
              className="rounded-md p-1 text-zinc-400 hover:bg-white/10 hover:text-white"><X size={14} /></button>
          </div>
          {roles.map((role) => {
            const { name, description } = LOCAL_SUBAGENT_ROLES[role];
            const active = selected.includes(role);
            return (
              <button key={role} type="button" aria-pressed={active} onClick={() => toggle(role)}
                className={cn("mb-0.5 flex w-full items-center gap-3 rounded-xl p-2.5 text-left hover:bg-white/5 focus-visible:outline-2",
                  active && "bg-white/5")}>
                <SubagentMark name={name} />
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2 text-[13px] font-medium text-zinc-100">
                    {name}<span className="font-mono text-[11px] font-normal text-zinc-400">@{role}</span>
                  </span>
                  <span className="mt-0.5 block text-[11px] leading-4 text-zinc-400">{description}</span>
                </span>
                <span className={cn("grid size-4 shrink-0 place-items-center rounded-[5px] border",
                  active ? "border-emerald-300 bg-emerald-300 text-zinc-950" : "border-zinc-600")}>
                  {active ? <Check size={12} strokeWidth={3} /> : null}
                </span>
              </button>
            );
          })}
          <div className="mt-1 flex items-center gap-3 border-t border-white/10 px-2.5 pb-1.5 pt-3">
            <p className="flex-1 text-[11px] leading-4 text-zinc-400">{available
              ? switchToPlan ? "Use Plan mode to run read-only subagents. Each uses additional tokens." : "Agents share your task and @files. Each runs in parallel and uses additional tokens."
              : setupLabel === "Connect" ? "Connect OpenAI to run read-only subagents." : "Choose an OpenAI model for these tasks."}</p>
            <button type="button" className="rounded-lg bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 hover:bg-white"
              onClick={() => { setOpen(false); if (available) { if (selected.length) switchToPlan?.(); focusComposer(); } else openSettings(); }}>
              {!available ? setupLabel : switchToPlan && selected.length ? "Use Plan" : "Done"}
            </button>
          </div>
        </div>, document.body,
      ) : null}
    </div>
  );
}
