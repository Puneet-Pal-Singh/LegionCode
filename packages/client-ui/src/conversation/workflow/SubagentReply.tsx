import { cn } from "../../classnames.js";
import { WORKFLOW_CADENCE, WORKFLOW_RAIL } from "./workflowPresentation.js";
import { memo, useEffect, useRef, useState } from "react";
import { ChevronRight, MessageCircle, Square, ThumbsDown, ThumbsUp, Volume2, VolumeX } from "lucide-react";
import { SubagentMark } from "./SubagentMark.js";
import { MessageActions } from "../chat-message/MessageActions.js";
import { MarkdownMessageContent } from "../chat-message/MessageContent.js";
import { OutputMessage } from "../StoredOutput.js";

// Reactions stay in this view. Reading never hands workspace content to
// a remote speech service or stops playback started in another view.
function ReplyActions({ text }: { text: string }) {
  const [rating, setRating] = useState<"helpful" | "unhelpful">();
  const [voice, setVoice] = useState<SpeechSynthesisVoice>();
  const [state, setState] = useState<"idle" | "reading" | "error">("idle");
  const active = useRef<SpeechSynthesisUtterance | null>(null);
  useEffect(() => {
    const speech = window.speechSynthesis;
    if (!speech) return;
    const refresh = () => {
      const voices = speech.getVoices().filter(item => item.localService);
      setVoice(voices.find(item => item.default) ?? voices.find(item => item.lang === navigator.language) ?? voices[0]);
    };
    refresh();
    speech.addEventListener("voiceschanged", refresh);
    return () => {
      speech.removeEventListener("voiceschanged", refresh);
      if (active.current) {
        active.current = null;
        speech.cancel();
      }
    };
  }, []);
  function read() {
    const speech = window.speechSynthesis;
    if (active.current) {
      active.current = null;
      speech.cancel();
      setState("idle");
      return;
    }
    if (!voice || speech.speaking || speech.pending) return setState("error");
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    active.current = utterance;
    const finish = (failed: boolean) => {
      if (active.current !== utterance) return;
      active.current = null;
      setState(failed ? "error" : "idle");
    };
    utterance.onend = () => finish(false);
    utterance.onerror = () => finish(true);
    setState("reading");
    speech.speak(utterance);
  }
  const label = state === "reading" ? "Stop reading" : !voice ? "No local voice available"
    : state === "error" ? "Could not read aloud. Retry" : "Read aloud";
  const Icon = state === "reading" ? Square : state === "error" ? VolumeX : Volume2;
  return (
    <div className="mt-2 flex items-center gap-1.5 text-zinc-500 [&>div]:mt-0">
      <MessageActions content={text} isUser={false} />
      <span className="flex items-center">
        {(["helpful", "unhelpful"] as const).map(value => {
          const Thumb = value === "helpful" ? ThumbsUp : ThumbsDown;
          const title = "Mark " + value + " in this view";
          return <button type="button" key={value} title={title} aria-label={title} aria-pressed={rating === value}
            className="rounded py-1 hover:text-zinc-300 aria-pressed:text-zinc-100"
            onClick={() => setRating(rating === value ? undefined : value)}>
            <Thumb size={12} fill={rating === value ? "currentColor" : "none"} aria-hidden />
          </button>;
        })}
      </span>
      <button type="button" title={label} aria-label={label} disabled={!voice && state !== "reading"}
        className="rounded p-1 enabled:hover:text-zinc-300" onClick={read}>
        <Icon size={15} aria-hidden />
      </button>
    </div>
  );
}

// Child evidence supports normal Markdown and copy, but is never a root reply
// for artifact storage, export or first-response timing.
export const SubagentReply = memo(function SubagentReply({ text, truncated }: {
  text: string;
  truncated?: boolean;
}) {
  return (
    <article className="group mb-4 last:mb-0">
      <MarkdownMessageContent content={text} />
      {truncated && <p className="mt-2 text-xs text-zinc-400">Reply truncated</p>}
      <OutputMessage.Provider value={undefined}>
        <ReplyActions text={text} />
      </OutputMessage.Provider>
    </article>
  );
});

// Only show evidence that crossed the child boundary. A preview, a command
// or a message in the opposite direction is never a report to the parent.
export function ParentUpdates({ reports }: { reports: readonly { id: string; createdAt?: string }[] }) {
  if (!reports.length) return null;
  return (
    <details className="group/updates my-3 text-zinc-400">
      <summary className={cn(WORKFLOW_CADENCE, "flex w-fit cursor-pointer list-none items-center gap-2.5 rounded hover:text-zinc-100 focus-visible:outline-2")}>
        <SubagentMark name="parent" size={16} />
        1 agent updated
        <ChevronRight aria-hidden size={14} className="group-open/updates:rotate-90" />
      </summary>
      <ol aria-label="Updates to parent" className={cn(WORKFLOW_RAIL, "mt-1 space-y-1")}>
        {reports.map(report => (
          <li key={report.id} className={cn(WORKFLOW_CADENCE, "flex items-center gap-2.5")}
            title={report.createdAt ? new Date(report.createdAt).toLocaleString() : undefined}>
            <MessageCircle size={16} className="shrink-0" aria-hidden /> Sent message to parent
          </li>
        ))}
      </ol>
    </details>
  );
}
