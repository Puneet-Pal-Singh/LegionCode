import { settleReviewBatch } from "../hosted/cloudSupervision.js";
import { cloudReviewReceipt, type AppServerClient, type LifecycleProjection } from "@legioncode/sdk";
import { normalizeUserInputResponse, UserInputResponseSchema, type ItemId, type UserInputRequest } from "@repo/platform-protocol";
import { ArrowRight, Check, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, LoaderCircle, MessageCircleQuestion, Pencil, Square } from "lucide-react";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { cn } from "../../classnames.js";
import { ICON_BUTTON, PRIMARY_BUTTON, REQUEST_PANEL, SECONDARY_BUTTON } from "./approvalStyles.js";

import { CloudWorkerHost, DispatchReview } from "../hosted/CloudWorkers.js";
import { ChatExchangeRequest } from "../hosted/ChatExchangeRequest.js";
import type { CloudReviewDecision, PrivateReviewResult } from "@repo/platform-protocol";
import { reviewedWorkers } from "../hosted/reviewedWorkers.js";
import type { CloudHost, LocalPeer } from "../hosted/cloudDispatch.js";

interface Props {
  localPeer?: LocalPeer;
  workerHost?: CloudHost | null;
  client: Pick<AppServerClient, "submitUserInputResponse" | "cloudReview" | "claimChat">;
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

export function hasPendingChatExchange(projection: Props["projection"]): boolean {
  return Boolean(pendingQuestion(projection)?.request?.form?.chatExchange);
}

export function QuestionDock({ projection, client, canRespond, onStop, workerHost, localPeer }: Props) {
  const context = useContext(CloudWorkerHost);
  const pending = pendingQuestion(projection);
  const request = pending?.request;
  if (!projection || !pending || !request?.form) return null;
  if (request.form.chatExchange) return <ChatExchangeRequest
    key={JSON.stringify([projection.turnId, pending.itemId, request.requestId, workerHost?.source, localPeer?.sourceId])}
    client={client} projection={projection} host={workerHost ?? context} peer={localPeer} itemId={pending.itemId}
    form={request.form} onStop={onStop} exchange={request.form.chatExchange} requestId={request.requestId} canRespond={canRespond} />;
  if (request.form.cloudAssignments) return <CloudQuestion
    key={JSON.stringify([projection.turnId, projection.runtimeAttempt, pending.itemId, request.requestId])}
    client={client} projection={projection} workerHost={workerHost === undefined ? context : workerHost} itemId={pending.itemId}
    onStop={onStop} localPeer={localPeer} assignments={request.form.cloudAssignments} requestId={request.requestId} canRespond={canRespond} />;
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
    update({ selected, custom: multipleCustom ? draft.custom : "" });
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
      const choice = index && dock.querySelector<HTMLButtonElement>(`button[data-choice="${index}"]`);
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
    <section ref={panel} aria-label="Question" className={REQUEST_PANEL} aria-busy={busy}>
      <header className="flex shrink-0 items-center gap-2 text-[length:var(--lc-text-meta)] text-zinc-400">
        <MessageCircleQuestion size={16} aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{summary || "Question"}</span>
        {form.questions.length > 1 && <>
          <button className={ICON_BUTTON} type="button" aria-label="Previous question" disabled={busy || index === 0}
            onClick={() => { setIndex(index - 1); setError(null); }}><ChevronLeft size={16} /></button>
          <span>{index + 1} of {form.questions.length}</span>
          <button className={ICON_BUTTON} type="button" aria-label="Next question" disabled={busy || last}
            onClick={() => { setIndex(index + 1); setError(null); }}><ChevronRight size={16} /></button>
        </>}
        <button type="button" className={ICON_BUTTON} aria-expanded={!collapsed} aria-controls={label + "-body"}
          aria-label={collapsed ? "Expand question" : "Collapse question"} onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
        </button>
        {onStop && <button type="button" className={ICON_BUTTON} aria-label="Stop task" title="Stop task"
          disabled={busy} onClick={() => {
            if (canRespond()) void Promise.resolve().then(onStop).catch(() => setError("Couldn’t confirm stop. Check the task status."));
          }}><Square size={12} fill="currentColor" /></button>}
      </header>
      <div hidden={collapsed} id={label + "-body"} key={question.id} className="min-h-10 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
        {form.prompt && form.prompt !== question.question &&
          <p className="mb-1.5 whitespace-pre-wrap text-zinc-400">{form.prompt}</p>}
        <p id={label} aria-live="polite" className="whitespace-pre-wrap leading-relaxed">{question.question}</p>
        {question.multiple && <p className="mt-1 text-[length:var(--lc-text-meta)] text-zinc-400">Select all that apply</p>}
        {question.options.length > 0 && <div className="mt-2 grid gap-0.5">
          {question.options.map((option, i) => {
            const selected = draft.selected.includes(option.id);
            return (
              <button key={option.id} type="button" aria-pressed={selected} disabled={busy}
                className={cn("group flex min-h-9 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-white/5 focus-visible:outline-offset-[-2px] focus-visible:outline-zinc-300",
                  selected && "bg-white/10 hover:bg-white/10")}
                data-choice={i + 1} aria-keyshortcuts={i < 9 ? "Alt+" + (i + 1) : undefined}
                title={i < 9 ? optionKey + (i + 1) : undefined} onClick={() => toggle(option.id)}>
                <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-md border border-white/10 bg-white/5 text-[length:var(--lc-text-meta)] text-zinc-300">
                  {selected ? <Check size={13} /> : i + 1}
                </span>
                <span className="min-w-0 flex-1">{option.label}
                  {option.description && <span className="block text-[length:var(--lc-text-meta)] text-zinc-400">{option.description}</span>}
                </span>
                <ArrowRight aria-hidden="true" size={15} className="shrink-0 text-zinc-400 opacity-0 group-hover:opacity-100" />
              </button>
            );
          })}
        </div>}
      </div>
      {error && <p role="alert" className="text-[length:var(--lc-text-meta)] text-red-300">{error}</p>}
      <div className={cn("flex shrink-0 flex-wrap items-end justify-end gap-2", question.options.length && "items-center")}>
        {question.allowCustom && (
          <label className={cn("flex min-w-0 items-center gap-2 rounded-xl border px-3 py-2 focus-within:border-zinc-600",
            question.options.length ? "flex-[1_1_14rem] border-transparent" : "basis-full border-white/15")}>
            {question.options.length > 0 && <Pencil size={14} aria-hidden="true" className="shrink-0 text-zinc-400" />}
            <textarea aria-label="Reply" aria-describedby={collapsed ? undefined : label} key={question.id} disabled={busy}
              rows={question.options.length ? 1 : 2} maxLength={question.maxAnswerLength}
              className="max-h-28 min-w-0 flex-1 resize-none bg-transparent leading-5 outline-none [field-sizing:content] placeholder:text-zinc-400"
              value={draft.custom} placeholder={question.options.length ? "Or write your own response" : "Reply…"}
              onChange={(event) => update({ custom: event.target.value, selected: multipleCustom ? draft.selected : [] })}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                event.preventDefault();
                if (!event.repeat && answered) void advance(false);
              }} />
          </label>
        )}
        {!question.required && <button type="button" className={SECONDARY_BUTTON} disabled={busy}
          onClick={() => void advance(true)}>Skip</button>}
        <button type="button" className={PRIMARY_BUTTON} disabled={busy || !answered}
          onClick={() => void advance(false)}>
          {busy && <LoaderCircle className="motion-safe:animate-spin" size={14} />}
          {last ? "Send" : "Next"}
        </button>
      </div>
    </section>
  );
}

// The model may propose text. Only the host resolves the destination and
// returns identifiers after an explicit human action and confirmed admission.
function CloudQuestion({ workerHost: host, client, projection, assignments, requestId, itemId, canRespond, onStop, localPeer }: Props & {
  projection: LifecycleProjection; assignments: string[]; requestId: string; itemId: ItemId;
}) {
  const attempt = projection.runtimeAttempt;
  const [reply, setReply] = useState<string>();
  const [error, setError] = useState(false);
  const sending = useRef(false);
  const parent = host?.source.kind === "hosted" ? host.sessions.find(s => s.id === host.source.id) : undefined;
  const unavailable = !host?.owner ? "Connect a Cloud account to delegate work."
    : !host.workspaceId && host.source.kind !== "local" ? "Link this project to a Cloud repository before requesting workers."
    : parent?.dispatch ? "A Cloud worker cannot delegate further."
    : !attempt || (host.source.kind === "local" ? host.source.id !== attempt.threadId :
        !parent || parent.archivedAt || parent.userId !== host.owner || parent.workspaceId !== host.workspaceId ||
        parent.threadId !== attempt.threadId)
      ? "This proposal is unavailable outside its original parent turn." : undefined;
  // Hydration can deliver the account, workspace and parent in separate renders.
  const identity = host && !unavailable
    ? JSON.stringify([host.owner, host.workspaceId, host.source.kind, host.source.id]) : undefined;
  const [original, setOriginal] = useState(identity);
  useLayoutEffect(() => {
    if (identity && !original) setOriginal(identity);
  }, [identity, original]);
  const [saved, setSaved] = useState<PrivateReviewResult>();
  const [retained, setRetained] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [reload, setReload] = useState(0);
  const [stopping, setStopping] = useState(false);
  const live = useRef<AbortController | null>(null);
  const allowed = useRef(canRespond);
  const locked = useRef(false);
  const admitted = useRef(new Set<string>());
  const proposed = useRef<CloudReviewDecision | undefined>(undefined);
  allowed.current = canRespond;
  const scope = attempt && { review: "cloud" as const, turnId: projection.turnId, threadId: attempt.threadId,
    runAttemptId: attempt.runAttemptId, requestId, refs: assignments };
  const scopeKey = JSON.stringify(scope);
  useLayoutEffect(() => {
    if (!scope || stopping || reply) return;
    const controller = new AbortController();
    live.current = controller;
    locked.current = false;
    setBusy(false);
    setSaved(undefined);
    void client.cloudReview(scope, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      admitted.current = new Set(result.admitted);
      setSaved(result);
    }).catch(() => {
      if (!controller.signal.aborted) setNotice("Could not read the private review. Check the original parent turn.");
    });
    return () => controller.abort();
  }, [client, scopeKey, identity, reload, stopping, !!reply]);
  const stop = onStop && (() => {
    if (stopping) return;
    live.current?.abort();
    setStopping(true);
    void Promise.resolve().then(onStop).catch(() => {
      setNotice("Stop unconfirmed. Check the original choices before continuing.");
      setStopping(false);
    });
  });
  const answer = async (value: string) => {
    if (sending.current || stopping || !allowed.current()) return;
    sending.current = true;
    setReply(value);
    setError(false);
    try {
      const event = await client.submitUserInputResponse({
        turnId: projection.turnId, requestId, respondedBy: null,
        response: { answers: { cloudDispatch: { answers: [value] } } },
      });
      if (event.type !== "user_input.responded" || event.turnId !== projection.turnId ||
        event.requestId !== requestId || event.itemId !== itemId ||
        UserInputResponseSchema.parse(event.payload.response).answers.cloudDispatch?.answers[0] !== value ||
        (attempt && (attempt.threadId !== event.threadId || attempt.runAttemptId !== event.runAttemptId)))
        throw new Error("Dispatch receipt mismatch");
    } catch {
      sending.current = false;
      setError(true);
    }
  };
  const issue = unavailable ?? (original !== identity
    ? "Return to the original Cloud account and project to review this proposal." : undefined);
  const currentHost = issue ? null : host ?? null;
  const active = () => live.current?.signal.aborted === false && allowed.current();
  const submit = async (choice: CloudReviewDecision, launch: boolean, finish = false) => {
    const signal = live.current?.signal;
    if (!scope || !signal || signal.aborted || !active() || locked.current) return;
    locked.current = true;
    proposed.current = choice;
    setBusy(true);
    setNotice("");
    try {
      const result = await client.cloudReview({ ...scope, reserve: choice }, signal);
      if (signal.aborted || !active()) return;
      const winner = result.decision;
      if (!winner) throw new Error("Missing decision");
      setSaved(result);
      proposed.current = winner;
      for (const id of result.admitted ?? []) admitted.current.add(id);
      if (winner.id !== choice.id || JSON.stringify(winner) !== JSON.stringify(choice)) {
        setNotice("Another tab already confirmed this proposal. Only the saved choices are available.");
        return;
      }
      const workers = winner.slots.flatMap(slot => "dispatch" in slot ? [slot] : []);
      const inScope = () => !winner.target || (currentHost && currentHost.owner === winner.target.owner &&
        currentHost.workspaceId === winner.target.workspaceId && workers.every(({ dispatch }) =>
          dispatch.owner === currentHost.owner && dispatch.source.kind === currentHost.source.kind &&
          dispatch.source.id === currentHost.source.id && dispatch.turnId === scope.turnId &&
          dispatch.attemptId === scope.runAttemptId && dispatch.proposalId === scope.requestId));
      if (!inScope()) {
        setNotice("Return to the original account, project and parent turn to finish this review.");
        return;
      }
      const device = winner.target && currentHost?.source.kind === "local";
      const verifyParent = async () => {
        const current = await client.cloudReview(scope, signal);
        if (signal.aborted || !active() || current.deviceClosure || JSON.stringify(current.decision) !== JSON.stringify(winner))
          throw new Error("The local parent review is no longer active.");
      };
      // Once closure starts, retry only the original closure. Another view
      // may already have published a worker or closed an unadmitted slot.
      if (!finish && !result.deviceClosure) {
        const complete = await reviewedWorkers(currentHost, winner, launch, () => !signal.aborted && active(),
          admitted.current, verifyParent);
        if (signal.aborted || !active()) return;
        if (!complete) {
          setNotice("Some launches are unconfirmed. Retry the original requests or return their current status.");
          return;
        }
      }
      if (device && !result.deviceClosure) setSaved({ ...result, deviceClosure: "closing" });
      const receipt = device ? await client.cloudReview({ ...scope, finalizeDeviceReview: winner.id }, signal)
        : winner.target ? await client.cloudReview(scope, signal) : result;
      if (signal.aborted || !active()) return;
      if (!inScope() || JSON.stringify(receipt.decision) !== JSON.stringify(winner) ||
          JSON.stringify(receipt.assignments) !== JSON.stringify(result.assignments) ||
          (device && (receipt.deviceClosure !== "closed" || !receipt.admitted)))
        throw new Error("Review closure unconfirmed");
      const verified = new Set(receipt.admitted);
      if (verified.size !== (receipt.admitted?.length ?? 0) ||
          receipt.admitted?.some(id => !workers.some(slot => slot.sessionId === id)))
        throw new Error("Admission membership changed");
      admitted.current = verified;
      setSaved(receipt);
      if (!finish && workers.some(slot => !verified.has(slot.sessionId))) {
        setNotice("The parent cannot verify every Cloud admission. Return the saved status to keep those requests unconfirmed.");
        return;
      }
      if (currentHost && winner.target?.report) settleReviewBatch(currentHost, winner, verified);
      await answer(cloudReviewReceipt(receipt.assignments, winner, verified));
    } catch {
      if (!signal.aborted) setNotice("Could not confirm this review. Check the original account, checkout and worker status.");
    } finally {
      if (!signal.aborted) {
        locked.current = false;
        setBusy(false);
      }
    }
  };
  const localOnly = (indices: number[]) => submit({
    id: crypto.randomUUID(), slots: assignments.map((_, i) => ({ route: indices.includes(i) ? "local" : "skip" })),
  }, false);
  if (stopping) return <div className={REQUEST_PANEL} role="status">Stopping parent…</div>;
  if (reply) return <div className={REQUEST_PANEL} role="status">
    {error ? <>
      <button type="button" onClick={() => void answer(reply)}>Retry sending the result to this chat</button>
      <button type="button" onClick={() => { setReply(undefined); setReload(n => n + 1); }}>Recheck saved admissions</button>
    </> : "Returning the result to this chat…"}
  </div>;
  const stopButton = stop && <button type="button" onClick={stop}>Stop parent</button>;
  const message = notice && <p role="alert">{notice}</p>;
  if (!saved || !attempt) return <div className={REQUEST_PANEL}>
    {message || "Loading private review…"}
    {notice && <button type="button" onClick={() => { setNotice(""); setReload(n => n + 1); }}>Recheck</button>}
    {stopButton}
  </div>;
  const decision = saved.decision;
  if (decision) return <div className={REQUEST_PANEL}>
    {message}
    <p>Saved review</p>
    {decision.slots.map((slot, index) => <p key={index} className="[overflow-wrap:anywhere]">
      {index + 1} · {slot.route} · {"dispatch" in slot ? slot.text : saved.assignments[index]}
      {"dispatch" in slot && (saved.admitted?.includes(slot.sessionId) ? " · Admitted" :
        admitted.current.has(slot.sessionId) ? " · Cloud receipt seen, unconfirmed by parent" : " · Unconfirmed")}
    </p>)}
    {saved.deviceClosure === "closing" && <p>Closing worker requests. Reconnect to confirm their status or stop the parent.</p>}
    {decision.target && !saved.deviceClosure && <button type="button" disabled={busy || !currentHost} className={PRIMARY_BUTTON}
      onClick={() => void submit(decision, true)}>Retry original unconfirmed requests</button>}
    <button type="button" disabled={busy} onClick={() => void submit(decision, false, true)}>
      {saved.deviceClosure === "closing" ? "Retry closure and return status" : "Return saved choices and status"}
    </button>
    {stopButton}
  </div>;
  if (busy || proposed.current) return <div className={REQUEST_PANEL}>
    {message || "Confirming review…"}
    {!busy && <button type="button" onClick={() => proposed.current && void submit(proposed.current, true)}>Retry same review</button>}
    {stopButton}
  </div>;
  if (!currentHost) return <div className={REQUEST_PANEL}>
    {message}
    <p>{issue} Unselected assignments will be skipped.</p>
    {localPeer?.sourceId === attempt.threadId && !original && saved.assignments.map((text, i) =>
      <label key={i} className="block [overflow-wrap:anywhere]">
        <input type="checkbox" checked={retained.includes(i)} onChange={event =>
          setRetained(event.target.checked ? [...retained, i] : retained.filter(index => index !== i))} /> Keep locally · {text}
      </label>)}
    <button type="button" className={PRIMARY_BUTTON} onClick={() => void localOnly(
      localPeer?.sourceId === attempt.threadId && !original ? retained : [])}>Confirm choices</button>
    {stopButton}
  </div>;
  return <>{message}<DispatchReview host={currentHost} review={{ key: requestId, original: "", count: assignments.length,
    assignments: saved.assignments, proposal: { turnId: projection.turnId, attemptId: attempt.runAttemptId, proposalId: requestId } }}
    confirm={choice => submit(choice, true)} canSend={active} stop={stop}
    close={() => void localOnly([])} /></>;
}
