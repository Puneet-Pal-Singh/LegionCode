import { MenuItem } from "../../MenuItem.js";
import type { ApprovalGrantScope } from "@repo/platform-protocol";
import type { WorkflowApprovalOption } from "@legioncode/sdk";
import { ChevronDown, CornerDownLeft, LoaderCircle } from "lucide-react";
import type { ApprovalDecisionKind } from "@repo/shared-types";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../classnames.js";
import { useOutsideDismiss } from "../../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../../hooks/useViewportPopoverPosition.js";
import { formatApprovalDecisionLabel } from "./approvalDecisions.js";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "./approvalStyles.js";

interface ApprovalActionsProps {
  requireExplicitChoice?: boolean;
  decisions: ApprovalDecisionKind[];
  busyDecision: ApprovalDecisionKind | null;
  onResolve: (decision: ApprovalDecisionKind, scope?: ApprovalGrantScope) => Promise<void>;
  grantOptions: readonly WorkflowApprovalOption[];
}

const KEY_CAP = "rounded-md bg-current/10 px-1.5 py-0.5 font-sans text-[11px] leading-4";

export function ApprovalActions({
  decisions, busyDecision, onResolve, grantOptions, requireExplicitChoice,
}: ApprovalActionsProps) {
  const busy = busyDecision !== null;
  const hasOnce = decisions.includes("allow_once");
  const grants: Array<{ id: ApprovalDecisionKind; scope?: ApprovalGrantScope; option?: WorkflowApprovalOption }> = [];
  if (decisions.includes("allow_for_run")) grants.push({ id: "allow_for_run" });
  if (decisions.includes("allow_persistent_rule")) {
    for (const scope of ["matching_in_chat", "workspace_edits_in_chat"] as const) {
      const option = grantOptions.find(item => item.id === `allow_${scope}`);
      if (option) grants.push({ id: "allow_persistent_rule", scope, option });
    }
  }
  const focusLast = useRef(false);
  const pending = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const popupId = useId();
  const [expanded, setExpanded] = useState(false);
  const open = expanded && !busy && hasOnce && grants.length > 0;
  const position = useViewportPopoverPosition(open, trigger, panel, {
    placement: "above", keepTriggerVisible: true, preferredWidth: 336, minWidth: 240,
  });
  useOutsideDismiss(trigger, open, () => setExpanded(false), {
    additionalRefs: [panel], escapeFocusRef: trigger,
  });
  useLayoutEffect(() => {
    if (!open) {
      setExpanded(false);
      return;
    }
    // A hidden portal cannot receive focus until the placement pass completes.
    if (position.visibility === "visible") {
      const items = panel.current?.querySelectorAll("button");
      if (items?.length) items[focusLast.current ? items.length - 1 : 0]?.focus({ preventScroll: true });
    }
  }, [open, position.visibility]);

  function closeMenu() {
    setExpanded(false);
    trigger.current?.focus({ preventScroll: true });
  }

  function resolve(decision: ApprovalDecisionKind, scope?: ApprovalGrantScope) {
    if (pending.current || busy || !decisions.includes(decision)) return;
    pending.current = true;
    if (open) closeMenu();
    void onResolve(decision, scope).finally(() => { pending.current = false; });
  }

  const grantChoices = grants.map(({ id, option, scope }) => {
    return (
      <MenuItem key={scope ?? id} role={hasOnce ? "menuitem" : "button"} tabIndex={hasOnce ? -1 : undefined}
        disabled={busy} onClick={() => resolve(id, scope)}
        className="flex-col gap-1">
        <span className="w-full">{option?.label ?? formatApprovalDecisionLabel(id)}</span>
        {option?.description ? <span className="w-full text-xs text-zinc-400">{option.description}</span> : null}
      </MenuItem>
    );
  });

  return (
    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2" aria-busy={busy}>
      {busy && <LoaderCircle aria-label="Sending decision" role="status" size={15} className="motion-safe:animate-spin" />}
      {decisions.includes("abort") && (
        <button type="button" disabled={busy} onClick={() => resolve("abort")} className={SECONDARY_BUTTON}>Abort</button>
      )}
      {decisions.includes("deny") && (
        <button type="button" disabled={busy} onClick={() => resolve("deny")} className={SECONDARY_BUTTON}>
          Deny <kbd aria-hidden="true" className={KEY_CAP}>Esc</kbd>
        </button>
      )}
      {hasOnce ? (
        <div className="inline-flex rounded-full bg-zinc-50"
          onKeyDown={event => {
            if (!grants.length || (event.key !== "ArrowDown" && event.key !== "ArrowUp")) return;
            event.preventDefault();
            event.stopPropagation();
            focusLast.current = event.key === "ArrowUp";
            setExpanded(true);
          }}>
          <button type="button" disabled={busy} onClick={() => resolve("allow_once")}
            className={cn(PRIMARY_BUTTON, grants.length && "rounded-r-none pr-2")}>
            {requireExplicitChoice ? "Commit once" : "Allow once"}
            {!requireExplicitChoice && <kbd aria-hidden="true" className={KEY_CAP}><CornerDownLeft size={13} /></kbd>}
          </button>
          {grants.length > 0 && (
            <button type="button" ref={trigger} disabled={busy} aria-expanded={open} aria-controls={open ? popupId : undefined}
              aria-haspopup="menu" aria-label="More approval options"
              onClick={() => { focusLast.current = false; setExpanded(!open); }}
              className={cn(PRIMARY_BUTTON, "w-9 rounded-l-none border-l border-black/10 !px-0 focus-visible:ring-inset focus-visible:ring-zinc-500 focus-visible:ring-offset-0 [&>svg]:shrink-0")}>
              <ChevronDown size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : grantChoices}
      {open && createPortal(
        <div ref={panel} id={popupId} role="menu" aria-label="Approval scope" style={position}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            event.stopPropagation();
            const items = Array.from(event.currentTarget.querySelectorAll("button"));
            const current = items.indexOf(event.target as HTMLButtonElement);
            if (event.key === "Escape" || event.key === "Tab") {
              event.preventDefault();
              closeMenu();
            } else if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              if (!event.repeat) items[current]?.click();
            } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
              event.preventDefault();
              const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
                : (current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
              items[next]?.focus();
            }
          }}
          className="ui-surface-popover fixed z-50 w-80 overflow-y-auto p-1.5">
          {grantChoices}
        </div>, document.body,
      )}
    </div>
  );
}
