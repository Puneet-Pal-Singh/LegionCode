import type { AppServerClient, LifecycleProjection } from "@legioncode/sdk";
import { normalizeUserInputResponse, type ItemId, type UserInputRequest } from "@repo/platform-protocol";
import { ArrowRight, Check, ChevronLeft, ChevronRight, LoaderCircle, MessageCircleQuestion, Pencil } from "lucide-react";
import { useId, useRef, useState } from "react";
import { cn } from "../../classnames.js";
import { ICON_BUTTON, PRIMARY_BUTTON, REQUEST_PANEL, SECONDARY_BUTTON } from "./approvalStyles.js";

interface Props {
  client: Pick<AppServerClient, "submitUserInputResponse">;
  projection: LifecycleProjection | null | undefined;
  canRespond: () => boolean;
}

export function QuestionDock({ projection, client, canRespond }: Props) {
  if (!projection || projection.terminal || projection.pendingApproval || projection.recovery) return null;
  const pending = projection.items.find((item) =>
    item.kind === "user_input_request" && item.request?.state === "pending" && item.request.form);
  const request = pending?.request;
  if (!pending || !request?.form) return null;
  return <QuestionForm key={JSON.stringify([projection.turnId, projection.runtimeAttempt, pending.itemId, request.requestId])}
    client={client} projection={projection} itemId={pending.itemId} form={request.form}
    requestId={request.requestId} canRespond={canRespond} />;
}

interface Draft {
  selected: string[];
  custom: string;
}
const EMPTY: Draft = { selected: [], custom: "" };
function values(draft: Draft) {
  return draft.custom.trim() ? [...draft.selected, draft.custom] : draft.selected;
}

function QuestionForm({ form, requestId, itemId, client, projection, canRespond }: Props & {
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
  const label = useId();
  const question = form.questions[index]!;
  const draft = drafts[index] ?? EMPTY;
  const busy = delivery !== "idle";
  const last = index === form.questions.length - 1;
  const multipleCustom = question.multiple && question.customMultiple;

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
    update({ selected, custom: multipleCustom ? draft.custom : "" });
  }

  async function advance(skip: boolean) {
    if (sending.current || !canRespond() || (skip && question.required)) return;
    const next = skip ? update(EMPTY) : drafts;
    if (!last) {
      setIndex(index + 1);
      return;
    }
    const fields = form.questions.map((field, i) => [field.id, { answers: values(next[i] ?? EMPTY) }]);
    const missing = form.questions.findIndex((field, i) => field.required && !values(next[i] ?? EMPTY).length);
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
    <section aria-labelledby={label} className={REQUEST_PANEL} aria-busy={busy}>
      <header className="flex shrink-0 items-center gap-2 text-xs font-medium text-zinc-400">
        <MessageCircleQuestion size={16} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{question.header || "Question"}</span>
        {form.questions.length > 1 && <>
          <button className={ICON_BUTTON} type="button" aria-label="Previous question" disabled={busy || index === 0}
            onClick={() => { setIndex(index - 1); setError(null); }}><ChevronLeft size={16} /></button>
          <span>{index + 1} of {form.questions.length}</span>
          <button className={ICON_BUTTON} type="button" aria-label="Next question" disabled={busy || last}
            onClick={() => { setIndex(index + 1); setError(null); }}><ChevronRight size={16} /></button>
        </>}
      </header>
      <div key={question.id} className="min-h-10 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
        {form.prompt && form.prompt !== question.question &&
          <p className="mb-1.5 whitespace-pre-wrap text-zinc-400">{form.prompt}</p>}
        <p id={label} aria-live="polite" className="whitespace-pre-wrap leading-relaxed">{question.question}</p>
        {question.multiple && <p className="mt-1 text-xs text-zinc-400">Select all that apply</p>}
        {question.options.length > 0 && <div className="mt-2 grid gap-0.5">
          {question.options.map((option, i) => {
            const selected = draft.selected.includes(option.id);
            return (
              <button key={option.id} type="button" aria-pressed={selected} disabled={busy}
                className={cn("group flex min-h-9 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-white/5 focus-visible:outline-offset-[-2px] focus-visible:outline-zinc-300",
                  selected && "bg-white/10 hover:bg-white/10")}
                onClick={() => toggle(option.id)}>
                <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-md border border-white/10 bg-white/5 text-xs text-zinc-300">
                  {selected ? <Check size={13} /> : i + 1}
                </span>
                <span className="min-w-0 flex-1">{option.label}
                  {option.description && <span className="block text-xs text-zinc-400">{option.description}</span>}
                </span>
                <ArrowRight aria-hidden="true" size={15} className="shrink-0 text-zinc-400 opacity-0 group-hover:opacity-100" />
              </button>
            );
          })}
        </div>}
      </div>
      {error && <p role="alert" className="text-xs text-red-300">{error}</p>}
      <div className={cn("flex shrink-0 flex-wrap items-end justify-end gap-2", question.options.length && "items-center")}>
        {question.allowCustom && (
          <label className={cn("flex min-w-0 items-center gap-2 rounded-xl border px-3 py-2 focus-within:border-zinc-600",
            question.options.length ? "flex-[1_1_14rem] border-transparent" : "basis-full border-white/15")}>
            {question.options.length > 0 && <Pencil size={14} aria-hidden="true" className="shrink-0 text-zinc-400" />}
            <textarea aria-label="Reply" aria-describedby={label} key={question.id} disabled={busy}
              rows={question.options.length ? 1 : 2} maxLength={question.maxAnswerLength}
              className="max-h-28 min-w-0 flex-1 resize-none bg-transparent leading-5 outline-none [field-sizing:content] placeholder:text-zinc-400"
              value={draft.custom} placeholder={question.options.length ? "Or write your own response" : "Reply…"}
              onChange={(event) => update({ custom: event.target.value, selected: multipleCustom ? draft.selected : [] })}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                if (!event.repeat && values(draft).length) void advance(false);
              }} />
          </label>
        )}
        {!question.required && <button type="button" className={SECONDARY_BUTTON} disabled={busy}
          onClick={() => void advance(true)}>Skip</button>}
        <button type="button" className={PRIMARY_BUTTON} disabled={busy || !values(draft).length}
          onClick={() => void advance(false)}>
          {busy && <LoaderCircle className="motion-safe:animate-spin" size={14} />}
          {last ? "Send" : "Next"}
        </button>
      </div>
    </section>
  );
}
