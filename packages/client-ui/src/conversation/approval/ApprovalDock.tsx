import type { ApprovalDecisionKind } from "@repo/shared-types";
import type { ApprovalGrantScope } from "@repo/platform-protocol";
import type { WorkflowApprovalOption } from "@legioncode/sdk";
import { FilePenLine, Hand, Square, SquareTerminal } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { shouldIgnoreGlobalKeyDown } from "../../hooks/global-keydown.js";
import { useTurnControls } from "../TurnControls.js";
import { ApprovalActions } from "./ApprovalActions.js";
import { ICON_BUTTON, REQUEST_PANEL } from "./approvalStyles.js";

interface ApprovalDockProps {
  requireExplicitChoice?: boolean;
  question: string;
  categoryLabel: string;
  title?: string;
  command?: string;
  grantOptions: readonly WorkflowApprovalOption[];
  decisions: ApprovalDecisionKind[];
  busyDecision: ApprovalDecisionKind | null;
  error: string | null;
  onResolve: (decision: ApprovalDecisionKind, scope?: ApprovalGrantScope) => Promise<void>;
  onStop: () => void;
  canStop: boolean;
}

export function ApprovalDock({
  requireExplicitChoice,
  question, categoryLabel, title, command, grantOptions, decisions,
  busyDecision, error, onResolve, onStop, canStop,
}: ApprovalDockProps) {
  const panel = useRef<HTMLElement>(null);
  const [confirmed, setConfirmed] = useState<symbol>();
  const evidence = useMemo(() => command ? Symbol() : undefined, [command]);
  const needsConfirmation = requireExplicitChoice && decisions.includes("allow_once");
  const label = useId();
  const Icon = categoryLabel === "Terminal" ? SquareTerminal : categoryLabel === "File change" ? FilePenLine : Hand;
  useEffect(() => {
    // Leave other fields and dialogs alone. Shortcuts belong to this request only.
    if (document.activeElement === document.body && panel.current?.getClientRects().length)
      panel.current.focus({ preventScroll: true });
  }, []);

  const controls = useTurnControls();
  return (
    <section ref={panel} tabIndex={-1} aria-labelledby={label} data-testid="lifecycle-approval"
      className={`${REQUEST_PANEL} outline-none`}
      onKeyDown={(event) => {
        if (event.defaultPrevented || shouldIgnoreGlobalKeyDown(event.nativeEvent) ||
            event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
            busyDecision || !event.currentTarget.contains(event.target as Node)) return;
        const decision = event.key === "Escape" ? "deny" :
          event.key === "Enter" && !requireExplicitChoice && event.currentTarget === event.target ? "allow_once" : null;
        if (!decision || !decisions.includes(decision)) return;
        event.stopPropagation();
        event.preventDefault();
        if (!event.repeat) void onResolve(decision);
      }}>
      <header className="flex shrink-0 items-center gap-2 text-[length:var(--lc-text-meta)] text-zinc-400">
        <Icon size={16} aria-hidden="true" />
        {categoryLabel}
        <button type="button" className={`${ICON_BUTTON} ml-auto`} aria-label="Stop generation"
          title="Stop generation" disabled={!canStop} onClick={onStop}>
          <Square size={12} fill="currentColor" aria-hidden="true" />
        </button>
      </header>
      {controls && <div ref={controls.setDock}
        className="flex min-w-0 flex-wrap items-center justify-between gap-2 empty:hidden"
        onKeyDown={event => event.stopPropagation()} />}
      <div className="min-h-6 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
        <p id={label} className="whitespace-pre-wrap leading-relaxed text-zinc-50">{question}</p>
        {title && title !== question ? <p className="mt-1 text-[length:var(--lc-text-body)] text-zinc-400">{title}</p> : null}
        {command ? (
          <pre dir="ltr" className="mt-2 whitespace-pre-wrap rounded-lg border border-white/5 bg-black/40 px-3 py-2.5 font-mono text-[length:var(--lc-text-meta)] leading-relaxed text-zinc-300">
            <code>{command}</code>
          </pre>
        ) : null}
        {needsConfirmation && command && <label className="mt-3 flex items-center gap-2">
          <input type="checkbox" checked={confirmed === evidence} disabled={!!busyDecision}
            onChange={event => setConfirmed(event.currentTarget.checked ? evidence : undefined)} />
          I reviewed the complete staged changes and commit identity.
        </label>}
      </div>
      {error && <p role="alert" className="max-h-16 shrink-0 overflow-y-auto break-words text-[length:var(--lc-text-meta)] text-red-300">{error}</p>}
      <ApprovalActions requireExplicitChoice={requireExplicitChoice}
        decisions={needsConfirmation && (!command || confirmed !== evidence)
          ? decisions.filter(option => option === "deny" || option === "abort") : decisions}
        busyDecision={busyDecision} onResolve={onResolve}
        grantOptions={grantOptions} />
    </section>
  );
}
