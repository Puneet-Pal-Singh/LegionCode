import type { WorkflowApprovalOption } from "@legioncode/sdk";
import { ChevronDown, CornerDownLeft, LoaderCircle } from "lucide-react";
import type { ApprovalDecisionKind } from "@repo/shared-types";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cn } from "../../classnames.js";
import { useOutsideDismiss } from "../../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../../hooks/useViewportPopoverPosition.js";
import { formatApprovalDecisionLabel } from "./approvalDecisions.js";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "./approvalStyles.js";

interface ApprovalActionsProps {
  decisions: ApprovalDecisionKind[];
  busyDecision: ApprovalDecisionKind | null;
  onResolve: (decision: ApprovalDecisionKind) => Promise<void>;
  matchingInChatOption: WorkflowApprovalOption | null;
}

const KEY_CAP = "rounded-md bg-current/10 px-1.5 py-0.5 font-sans text-[11px] leading-4";

export function ApprovalActions({
  decisions, busyDecision, onResolve, matchingInChatOption,
}: ApprovalActionsProps) {
  const busy = busyDecision !== null;
  const hasOnce = decisions.includes("allow_once");
  const grants = decisions.filter((id) => id === "allow_for_run" || id === "allow_persistent_rule");
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const popupId = useId();
  const [expanded, setExpanded] = useState(false);
  const open = expanded && !busy && hasOnce && grants.length > 0;
  const position = useViewportPopoverPosition(open, trigger, panel, { placement: "above" });
  useOutsideDismiss(trigger, open, () => setExpanded(false), {
    additionalRefs: [panel], escapeFocusRef: trigger,
  });
  useEffect(() => {
    if (open) panel.current?.querySelector("button")?.focus({ preventScroll: true });
    else setExpanded(false);
  }, [open]);

  function resolve(decision: ApprovalDecisionKind) {
    if (busy || !decisions.includes(decision)) return;
    setExpanded(false);
    void onResolve(decision);
  }

  const grantChoices = grants.map((id) => {
    const option = id === "allow_persistent_rule" ? matchingInChatOption : null;
    return (
      <button key={id} type="button" disabled={busy} onClick={() => resolve(id)}
        className="block w-full rounded-xl px-3 py-2 text-left text-sm text-zinc-100 hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-sky-400 disabled:opacity-50">
        {option?.label ?? formatApprovalDecisionLabel(id)}
        {option?.description ? <span className="mt-1 block text-xs text-zinc-400">{option.description}</span> : null}
      </button>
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
        <div className="inline-flex rounded-full bg-zinc-50">
          <button type="button" disabled={busy} onClick={() => resolve("allow_once")}
            className={cn(PRIMARY_BUTTON, grants.length && "rounded-r-none pr-2")}>
            Allow once
            <kbd aria-hidden="true" className={KEY_CAP}><CornerDownLeft size={13} /></kbd>
          </button>
          {grants.length > 0 && (
            <button type="button" ref={trigger} disabled={busy} aria-expanded={open} aria-controls={open ? popupId : undefined}
              aria-label="More approval options" onClick={() => setExpanded(!open)}
              className={cn(PRIMARY_BUTTON, "w-9 rounded-l-none border-l border-black/10 px-0")}>
              <ChevronDown size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      ) : grantChoices}
      {open && createPortal(
        <div ref={panel} id={popupId} role="group" aria-label="Approval scope" style={position}
          onKeyDown={(event) => {
            const current = event.target;
            const edge = event.shiftKey ? event.currentTarget.firstElementChild : event.currentTarget.lastElementChild;
            if (event.key === "Escape" || (event.key === "Tab" && current === edge)) {
              event.preventDefault();
              event.stopPropagation();
              setExpanded(false);
              trigger.current?.focus();
            }
          }}
          className="fixed z-50 w-80 overflow-y-auto rounded-2xl border border-white/10 bg-[#303030] p-1.5 shadow-xl">
          {grantChoices}
        </div>, document.body,
      )}
    </div>
  );
}
