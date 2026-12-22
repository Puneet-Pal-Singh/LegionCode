import { Check, ChevronDown } from "lucide-react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../classnames.js";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";
import { REVIEW_SOURCE_LABELS, type ReviewScope } from "./reviewScope.js";

interface ReviewScopeDropdownProps {
  value: ReviewScope;
  onChange: (scope: ReviewScope) => void;
  canonicalAvailable?: boolean;
  className?: string;
  availableScopes?: readonly ReviewScope[];
}

const labels = {
  "git-changes": REVIEW_SOURCE_LABELS.live_git.scope,
  "prompt-artifact": REVIEW_SOURCE_LABELS.prompt_artifact.scope,
  "turn-diff": REVIEW_SOURCE_LABELS.turn_diff.scope,
};

export function ReviewScopeDropdown({
  value, onChange, canonicalAvailable, className, availableScopes,
}: ReviewScopeDropdownProps) {
  const scopes: readonly ReviewScope[] = availableScopes ?? [
    "git-changes", canonicalAvailable ? "turn-diff" : "prompt-artifact",
  ];
  return <ReviewScopeMenu
    className={className}
    label={labels[value]}
    choices={scopes.map(scope => ({
      key: scope, label: labels[scope], selected: scope === value, select: () => onChange(scope),
    }))}
    pendingBranch={!availableScopes}
  />;
}

type Choice = { key: string; label: string; selected: boolean; select: () => void };

export function ReviewScopeMenu({ className, label, choices, repositories, pendingBranch }: {
  className?: string;
  label: string;
  choices: readonly Choice[];
  repositories?: { names: readonly string[]; open: (index: number) => void };
  pendingBranch?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const additionalRefs = useMemo(() => [panel], []);
  const dismiss = useCallback(() => setOpen(false), []);
  const position = useViewportPopoverPosition(open, trigger, panel, {
    align: "auto", placement: "auto", preferredWidth: repositories ? 300 : 228, gap: 4, keepTriggerVisible: true,
  });
  useOutsideDismiss(trigger, open, dismiss, { additionalRefs, escapeFocusRef: trigger });
  useLayoutEffect(() => {
    if (open && position.visibility === "visible") {
      panel.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    }
  }, [open, position.visibility]);

  function choose(action: () => void) {
    dismiss();
    trigger.current?.focus();
    action();
  }

  return (
    <div className={cn("min-w-0", className)}>
      <button
        ref={trigger}
        type="button"
        onClick={() => setOpen(!open)}
        className="inline-flex max-w-full items-center gap-2 rounded-lg bg-transparent px-2 py-1.5 text-sm font-medium text-zinc-200 transition-colors hover:bg-zinc-900"
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
      >
        <span className="truncate">{label}</span>
        <ChevronDown size={14} className={cn("shrink-0 text-zinc-500 transition-transform", open && "rotate-180")} />
      </button>
      {open && createPortal(
        <div
          ref={panel}
          role="menu"
          aria-label="Changes source"
          style={position}
          className="z-[125] overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950 p-1.5 text-sm shadow-2xl"
          onKeyDown={event => {
            if (event.key === "Tab") {
              dismiss();
              trigger.current?.focus();
              return;
            }
            const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
            const index = items.findIndex(item => item === document.activeElement);
            const next = event.key === "ArrowDown" ? (index + 1) % items.length
              : event.key === "ArrowUp" ? (index - 1 + items.length) % items.length
              : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
            if (next !== null) {
              event.preventDefault();
              items[next]?.focus();
            }
          }}
        >
          {choices.map(option => (
            <button
              key={option.key}
              type="button"
              role="menuitemradio"
              aria-checked={option.selected}
              onClick={() => choose(option.select)}
              className={cn(
                "flex w-full items-center justify-between gap-3 rounded-md px-3 py-2 text-left transition-colors",
                option.selected ? "bg-zinc-800 text-white" : "text-zinc-300 hover:bg-zinc-900 hover:text-white",
              )}
            >
              {option.label}
              {option.selected && <Check size={14} className="text-zinc-300" />}
            </button>
          ))}
          {pendingBranch && <button type="button" role="menuitem" disabled
            className="flex w-full items-center justify-between gap-3 px-3 py-2 text-zinc-600">
            Branch changes <span className="text-xs uppercase tracking-wide">Coming soon</span>
          </button>}
          {repositories && repositories.names.length > 0 && (
            <div role="group" aria-label="Cloud repositories" className="mt-1 border-t border-zinc-800 pt-1">
              <div className="px-3 py-1 text-xs text-zinc-400">Cloud repositories</div>
              {repositories.names.map((name, index) => (
                <button key={name} type="button" role="menuitem" title={name}
                  onClick={() => choose(() => repositories.open(index))}
                  className="block w-full truncate rounded-md px-3 py-2 text-left text-zinc-300 hover:bg-zinc-900 hover:text-white">
                  {name}
                </button>
              ))}
            </div>
          )}
        </div>,
        document.body,
      )}
    </div>
  );
}
