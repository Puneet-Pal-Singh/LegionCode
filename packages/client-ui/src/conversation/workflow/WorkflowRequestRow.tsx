import { useState } from "react";
import { ChevronRight, Hand, MessageCircle } from "lucide-react";
import type { WorkflowItem, WorkflowRequest } from "@legioncode/sdk";
import { cn } from "../../classnames.js";

const REQUEST_STATE_LABELS = {
  approved: "Accepted",
  denied: "Denied",
  cancelled: "Cancelled",
  timed_out: "Expired",
  answered: "Answered",
  resolved: "Resolved",
} as const;

/** Permission and question history is rendered from SDK replay, including its answer. */
export function WorkflowRequestRow({
  item,
  className,
}: {
  item: WorkflowItem;
  className: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const approval = item.kind === "approval_request";
  const Icon = approval ? Hand : MessageCircle;
  const request = item.request;
  const count = request?.questions.length;
  const exchange = request?.form?.chatExchange;
  if (exchange) {
    const done = request.state === "answered";
    const action = { read_chat: "Read chat", send_message_to_chat: "Message to chat", wait_for_chat: "Wait for chat" }[exchange.action];
    return <details className="min-w-0 px-1 py-1 text-sm text-zinc-400">
      <summary className="cursor-pointer truncate">{action} · {exchange.target}{done ? "" : " · " + request.state}</summary>
      {exchange.message && <p className="p-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{exchange.message}</p>}
      {done && <p className="max-h-48 overflow-auto p-2 whitespace-pre-wrap [overflow-wrap:anywhere]">{request.answers.map(a => a.value).join(" ")}</p>}
    </details>;
  }
  const label = approval
    ? request && request.state !== "pending" ? REQUEST_STATE_LABELS[request.state] + " permission request" : "Requested permission"
    : count
      ? `Asked ${count} ${count === 1 ? "question" : "questions"}`
      : "Asked questions";
  const answered = !approval && request?.state === "answered";

  return (
    <div data-item-id={item.itemId} data-item-status={item.status}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={`View details for ${label}`}
        onClick={() => setExpanded((value) => !value)}
        className={cn(
          "flex max-w-full items-center gap-2 text-left text-zinc-400 hover:text-zinc-100",
          className,
        )}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        {answered && count ? (
          <>
            <span className="min-w-0 truncate">{request.questions.map(q => q.question).join(" · ")}</span>
            <span className="max-w-[40%] shrink-0 truncate text-zinc-200">
              {request.answers.map(answer => answer.value).join(" · ") || "Skipped"}
            </span>
          </>
        ) : <span>{label}</span>}
        <ChevronRight
          className={cn(
            "h-3.5 w-3.5 shrink-0 transition-transform",
            expanded && "rotate-90",
          )}
          aria-hidden="true"
        />
      </button>
      {expanded ? (
        <div className="ml-6 space-y-2 py-1 text-[length:var(--lc-text-body)] leading-5 text-zinc-400">
          {request ? <RequestDetails request={request} /> : <p>{item.text || item.detail}</p>}
          {request && !answered && request.answers.length === 0 ? (
            <p className="text-zinc-500">
              {request.state === "pending"
                ? approval
                  ? "Awaiting approval"
                  : "Waiting for your answer"
                : REQUEST_STATE_LABELS[request.state]}
            </p>
          ) : null}
        </div>
      ) : null}
      {answered ? (
        <div
          aria-label="Your answers"
          role="group"
          className="ml-auto mt-3 w-fit max-w-[92%] rounded-2xl bg-[var(--lc-color-surface-elevated)] px-4 py-2.5 text-left text-[length:var(--lc-text-body)] leading-relaxed text-[var(--lc-color-text-primary)] sm:max-w-[62%]"
        >
          <RequestDetails request={request} reply />
        </div>
      ) : null}
    </div>
  );
}

function RequestDetails({
  request,
  reply = false,
}: {
  request: WorkflowRequest;
  reply?: boolean;
}) {
  return (
    <div className="space-y-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
      {request.questions.map((question) => {
        const answers = request.answers.filter((answer) => answer.questionId === question.id);
        return (
          <div key={question.id}>
            <p className={reply ? "text-[length:var(--lc-text-body)] leading-5 text-[var(--lc-color-text-secondary)]" : undefined}>
              {question.question}
            </p>
            {answers.map((answer, index) => (
              <p key={index} className={cn("mt-1", !reply && "text-zinc-500")}>
                {answer.value}
              </p>
            ))}
            {!answers.length && request.state === "answered" ? <p className="mt-1">No answer</p> : null}
          </div>
        );
      })}
    </div>
  );
}
