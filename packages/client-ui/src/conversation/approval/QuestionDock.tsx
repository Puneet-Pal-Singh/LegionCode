import type { AppServerClient, LifecycleProjection } from "@legioncode/sdk";
import { normalizeUserInputResponse, type ItemId, type UserInputRequest } from "@repo/platform-protocol";
import { ChevronDown, ChevronLeft, ChevronUp, LoaderCircle, Square, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { ICON_BUTTON, REQUEST_BUTTON, REQUEST_PANEL } from "./approvalStyles.js";

interface Props {
  client: Pick<AppServerClient, "submitUserInputResponse">;
  projection: LifecycleProjection | null | undefined;
  canRespond: () => boolean;
  onStop?: () => void | Promise<void>;
}

function pendingQuestion(projection: Props["projection"]) {
  if (!projection || projection.terminal || projection.pendingApproval || projection.recovery) return null;
  return projection.items.find((item) =>
    item.kind === "user_input_request" && item.request?.state === "pending" && item.request.form);
}

export function hasPendingQuestion(projection: Props["projection"]): boolean {
  return Boolean(pendingQuestion(projection));
}

export function QuestionDock({ projection, client, canRespond, onStop }: Props) {
  const pending = pendingQuestion(projection);
  const request = pending?.request;
  if (!projection || !pending || !request?.form) return null;
  return <QuestionForm key={JSON.stringify([projection.turnId, projection.runtimeAttempt, pending.itemId, request.requestId])}
    client={client} projection={projection} itemId={pending.itemId} form={request.form}
    requestId={request.requestId} canRespond={canRespond} onStop={onStop} />;
}

interface Draft {
  selected: string[];
  custom: string;
}
const EMPTY: Draft = { selected: [], custom: "" };
function values(draft: Draft, question: UserInputRequest["questions"][number]) {
  if (!draft.custom.trim()) return draft.selected;
  return question.multiple && question.customMultiple ? [...draft.selected, draft.custom] : [draft.custom];
}

function QuestionForm({ form, requestId, itemId, client, projection, canRespond, onStop }: Props & {
  form: UserInputRequest;
  projection: LifecycleProjection;
  requestId: string;
  itemId: ItemId;
}) {
  const [index, setIndex] = useState(0);
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [delivery, setDelivery] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  const panel = useRef<HTMLElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const label = useId();
  const question = form.questions[index]!;
  const draft = drafts[index] ?? EMPTY;
  const busy = delivery !== "idle";
  const last = index === form.questions.length - 1;
  const summary = collapsed ? question.question : question.header;
  const multipleCustom = question.multiple && question.customMultiple;
  const answered = values(draft, question).length > 0;
  const optionKey = typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌥" : "Alt+";

  function update(next: Draft) {
    const copy = drafts.slice();
    copy[index] = next;
    setDrafts(copy);
    setError(null);
    return copy;
  }

  function toggle(id: string) {
    const selected = draft.selected.includes(id)
      ? draft.selected.filter((current) => current !== id)
      : question.multiple ? [...draft.selected, id] : [id];
    update({ ...draft, selected });
  }

  useEffect(() => {
    if (busy || collapsed) return;
    function selectOption(event: KeyboardEvent) {
      const dock = panel.current;
      if (!dock || !dock.getClientRects().length || event.defaultPrevented || event.isComposing ||
          !event.altKey || event.metaKey || event.ctrlKey || event.shiftKey ||
          (document.activeElement !== document.body && !dock.contains(document.activeElement))) return;
      // Option+digit on macOS produces a symbol in event.key.
      const index = /^Digit([1-9])$/.exec(event.code)?.[1];
      const choice = index && dock.querySelector<HTMLInputElement>(`input[data-choice="${index}"]`);
      if (!choice) return;
      event.preventDefault();
      if (!event.repeat) {
        choice.focus();
        choice.click();
      }
    }
    window.addEventListener("keydown", selectOption);
    return () => window.removeEventListener("keydown", selectOption);
  }, [busy, collapsed]);

  async function advance(skip: boolean) {
    if (sending.current || !canRespond() || (skip ? question.required : !answered)) return;
    const next = skip ? update(EMPTY) : drafts;
    setCollapsed(false);
    if (!last) {
      setIndex(index + 1);
      return;
    }
    const fields = form.questions.map((field, i) => [field.id, { answers: values(next[i] ?? EMPTY, field) }]);
    const missing = form.questions.findIndex((field, i) => field.required && !values(next[i] ?? EMPTY, field).length);
    if (missing >= 0) {
      setIndex(missing);
      setError("Answer this question before sending.");
      return;
    }
    let response;
    try {
      response = normalizeUserInputResponse(form, { answers: Object.fromEntries(fields) });
    } catch {
      setError("Check for duplicate answers or shorten your reply.");
      return;
    }
    sending.current = true;
    setDelivery("sending");
    setError(null);
    try {
      const event = await client.submitUserInputResponse({
        turnId: projection.turnId, requestId, respondedBy: null, response,
      });
      const attempt = projection.runtimeAttempt;
      if (event.type !== "user_input.responded" || event.requestId !== requestId || event.itemId !== itemId ||
          event.turnId !== projection.turnId || (attempt && (event.threadId !== attempt.threadId ||
          event.runAttemptId !== attempt.runAttemptId)) ||
          JSON.stringify(normalizeUserInputResponse(form, event.payload.response)) !== JSON.stringify(response)) {
        throw new Error("Mismatched question receipt");
      }
      setDelivery("sent");
    } catch {
      sending.current = false;
      setDelivery("idle");
      setError("Couldn’t confirm your reply. Your answers are here to retry.");
    }
  }

  if (delivery === "sent") return <div role="status" className={REQUEST_PANEL}>Reply sent</div>;
  return (
    <section ref={panel} aria-label="Question" aria-busy={busy}
      className="lc-request-panel mx-auto flex max-h-[min(60dvh,36rem)] min-w-0 flex-col overflow-y-auto overscroll-contain text-sm text-zinc-300">
      <div className="mx-[min(5%,1.25rem)] -mb-4 flex min-h-16 flex-col rounded-t-2xl border border-b-0 border-white/[0.065] bg-[rgb(var(--lc-composer-rgb))] px-[min(5%,1.4rem)] pt-1.5 pb-6">
        <header className="flex shrink-0 items-center gap-1 text-xs text-zinc-400">
          <span className="min-w-0 flex-1 truncate">Question{summary ? " · " + summary : ""}</span>
          {form.questions.length > 1 && <span aria-live="polite" className="tabular-nums">{index + 1}/{form.questions.length}</span>}
          <button className={ICON_BUTTON} type="button" aria-expanded={!collapsed} aria-controls={label + "-body"}
            aria-label={collapsed ? "Expand question" : "Collapse question"} onClick={() => setCollapsed(!collapsed)}>
            {collapsed ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
          {!question.required && <button type="button" className={ICON_BUTTON} aria-label="Skip question" title="Skip question"
            disabled={busy} onClick={() => void advance(true)}><X size={15} /></button>}
        </header>
        <div hidden={collapsed} id={label + "-body"} key={question.id}
          className="min-h-0 overflow-y-auto overscroll-contain py-1.5 [overflow-wrap:anywhere]">
          {form.prompt && form.prompt !== question.question &&
            <p className="mb-1.5 whitespace-pre-wrap text-zinc-400">{form.prompt}</p>}
          <p id={label} aria-live="polite" className="whitespace-pre-wrap leading-relaxed">{question.question}</p>
          {question.multiple && <p className="mt-1 text-xs text-zinc-400">Select all that apply</p>}
          {question.options.length > 0 &&
            <div role={question.multiple ? "group" : "radiogroup"} aria-labelledby={label} className="mt-1">
              {question.options.map((option, i) => (
                <label key={option.id} className="flex min-h-8 cursor-pointer items-center gap-2.5 py-1 text-zinc-400 hover:text-zinc-100 has-checked:text-zinc-100">
                  <input type={question.multiple ? "checkbox" : "radio"} name={label} disabled={busy}
                    className="size-4 shrink-0 cursor-pointer accent-blue-500 [color-scheme:dark]"
                    checked={draft.selected.includes(option.id)} onChange={() => toggle(option.id)}
                    data-choice={i + 1} aria-keyshortcuts={i < 9 ? "Alt+" + (i + 1) : undefined} />
                  <span className="min-w-0 flex-1">{option.label}
                    {option.description && <span className="block text-xs text-zinc-400">{option.description}</span>}
                  </span>
                  {i < 9 && <kbd aria-hidden="true" className="shrink-0 rounded bg-white/[0.07] px-1.5 py-0.5 font-sans text-xs tabular-nums text-zinc-400">
                    {optionKey}{i + 1}
                  </kbd>}
                </label>
              ))}
            </div>}
        </div>
      </div>
      <div className="composer-surface relative shrink-0 focus-within:border-white/15">
        {question.allowCustom && <textarea key={question.id} aria-label="Your answer" aria-describedby={label}
          disabled={busy} rows={2} maxLength={question.maxAnswerLength}
          className="mb-2 max-h-[min(22dvh,8rem)] min-h-12 w-full resize-none bg-transparent text-zinc-100 outline-none [field-sizing:content]"
          value={draft.custom} placeholder={!question.options.length ? "Type your answer"
            : multipleCustom ? "Add your own answer" : "Type your own answer, or leave this blank to use your selection"}
          onChange={(event) => update({ ...draft, custom: event.target.value })}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!event.repeat && answered) void advance(false);
          }} />}
        {error && <p role="alert" className="mb-2 text-xs text-red-300">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onStop && <button type="button" className={ICON_BUTTON + " mr-auto"} aria-label="Stop task" title="Stop task"
            disabled={busy} onClick={() => {
              if (canRespond()) void Promise.resolve().then(onStop).catch(() => setError("Couldn’t confirm stop. Check the task status."));
            }}><Square size={13} fill="currentColor" /></button>}
          {index > 0 && <button type="button" className={REQUEST_BUTTON + " text-zinc-400 hover:text-zinc-100"}
            disabled={busy} onClick={() => { setCollapsed(false); setIndex(index - 1); setError(null); }}>
            <ChevronLeft size={14} /> Back
          </button>}
          <button type="button" className={REQUEST_BUTTON + " bg-blue-600 text-white hover:bg-blue-500 disabled:opacity-60"}
            disabled={busy || !answered} onClick={() => void advance(false)}>
            {busy && <LoaderCircle className="motion-safe:animate-spin" size={14} />}
            {last ? "Submit" : "Next"}
          </button>
        </div>
      </div>
    </section>
  );
}
