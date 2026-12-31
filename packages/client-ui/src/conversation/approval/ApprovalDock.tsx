import type { ApprovalDecisionKind } from "@repo/shared-types";
import type { ApprovalGrantScope } from "@repo/platform-protocol";
import type { WorkflowApprovalOption } from "@legioncode/sdk";
import { FilePenLine, Hand, Square, SquareTerminal } from "lucide-react";
import { useEffect, useId, useRef } from "react";
import { shouldIgnoreGlobalKeyDown } from "../../hooks/global-keydown.js";
import { ApprovalActions } from "./ApprovalActions.js";
import { ICON_BUTTON, REQUEST_PANEL } from "./approvalStyles.js";

import { useWorkerReview, type WorkerReviewSource } from "./WorkerApprovalReview.js";

interface ApprovalDockProps {
  question: string;
  categoryLabel: string;
  title?: string;
  command?: string;
  grantOptions: readonly WorkflowApprovalOption[];
  decisions: ApprovalDecisionKind[];
  busyDecision: ApprovalDecisionKind | null;
  error: string | null;
  workerReview?: WorkerReviewSource;
  onResolve: (decision: ApprovalDecisionKind, scope?: ApprovalGrantScope, workerReviewId?: string) => Promise<void>;
  onStop: () => void;
  canStop: boolean;
}

export function ApprovalDock({
  question, categoryLabel, title, command, grantOptions, decisions,
  busyDecision, error, onResolve, onStop, canStop, workerReview,
}: ApprovalDockProps) {
  const { privateAction, review, details } = useWorkerReview(workerReview);
  const offered = privateAction ? decisions.filter(id =>
    id === "deny" || id === "abort" || (id === "allow_once" && review)) : decisions;
  const panel = useRef<HTMLElement>(null);
  const label = useId();
  const Icon = categoryLabel === "Terminal" ? SquareTerminal : categoryLabel === "File change" ? FilePenLine : Hand;
  useEffect(() => {
    // Leave other fields and dialogs alone. Shortcuts belong to this request only.
    if (document.activeElement === document.body && panel.current?.getClientRects().length)
      panel.current.focus({ preventScroll: true });
  }, []);

  return (
    <section ref={panel} tabIndex={-1} aria-labelledby={label} data-testid="lifecycle-approval"
      className={`${REQUEST_PANEL} outline-none`}
      onKeyDown={(event) => {
        if (event.defaultPrevented || shouldIgnoreGlobalKeyDown(event.nativeEvent) ||
            event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
            busyDecision || !event.currentTarget.contains(event.target as Node)) return;
        const decision = event.key === "Escape" ? "deny" :
          !privateAction && event.key === "Enter" && event.currentTarget === event.target ? "allow_once" : null;
        if (!decision || !offered.includes(decision)) return;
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
      <div className="min-h-6 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
        <p id={label} className="whitespace-pre-wrap leading-relaxed text-zinc-50">{question}</p>
        {privateAction && details}
        {!privateAction && title && title !== question ? <p className="mt-1 text-[length:var(--lc-text-body)] text-zinc-400">{title}</p> : null}
        {!privateAction && command ? (
          <pre dir="ltr" className="mt-2 whitespace-pre-wrap rounded-lg border border-white/5 bg-black/40 px-3 py-2.5 font-mono text-[length:var(--lc-text-meta)] leading-relaxed text-zinc-300">
            <code>{command}</code>
          </pre>
        ) : null}
      </div>
      {error && <p role="alert" className="max-h-16 shrink-0 overflow-y-auto break-words text-[length:var(--lc-text-meta)] text-red-300">{error}</p>}
      <ApprovalActions decisions={offered} busyDecision={busyDecision}
        onResolve={(decision, scope) => onResolve(decision, scope, decision === "allow_once" ? review?.reviewId : undefined)}
        grantOptions={grantOptions} />
    </section>
  );
}
