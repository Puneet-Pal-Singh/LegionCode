import { useEffect, useRef, useState } from "react";
import { selectReportedTokens } from "@legioncode/client-ui";
import type { ContextBudgetSnapshot, UsageCostSnapshot } from "@legioncode/sdk";

export type ComposerPanel = "goal" | "usage" | "feedback";
const headings = { goal: "Task goal", usage: "Usage and limits", feedback: "Prepare feedback" };
const button = "rounded-md bg-white/10 px-3 py-1.5 text-sm hover:bg-white/15 disabled:opacity-50";

export function ComposerCommandDialog({ panel, goal, onSetGoal, budget, usage, onClose }: {
  panel: ComposerPanel;
  goal?: string;
  onSetGoal: (value: string) => void;
  budget: ContextBudgetSnapshot | null;
  usage: UsageCostSnapshot | null;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const reported = selectReportedTokens(usage);
  const [text, edit] = useState(panel === "goal" ? goal ?? "" : "");
  const [status, report] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return (
    <dialog ref={dialog} aria-label={headings[panel]} onCancel={onClose}
      className="m-auto w-[min(28rem,92vw)] space-y-4 rounded-xl border border-white/10 bg-zinc-900 p-5 text-sm text-zinc-200 shadow-xl backdrop:bg-black/50">
      <h2 className="font-medium text-white">{headings[panel]}</h2>
      {panel === "usage" ? <>
        {budget && <p>
          {budget.modelId} · {budget.measurementSource === "estimate" && "Estimated "}
          {budget.tokensUsed.toLocaleString()} of {budget.contextWindowLimit.toLocaleString()} context tokens used
        </p>}
        {usage && <p>
          {reported.input == null ? "Input unavailable" : `${reported.input.toLocaleString()} input`} ·{" "}
          {reported.output == null ? "Output unavailable" : `${reported.output.toLocaleString()} output`}
        </p>}
        <p className="text-xs text-zinc-400">{!budget && !usage && "Send a message to see reported usage. "}
          Provider account quotas are unavailable in local chats.</p>
      </> : <>
        <p className="text-zinc-400">{panel === "goal"
          ? "Include this goal with each message while this task is open. You control when to send the next message."
          : "Describe what happened and what you expected. Copy the report to share it yourself. Logs and chat history are excluded."}</p>
        <textarea autoFocus aria-label={headings[panel]} value={text} onChange={e => { edit(e.target.value); report(""); }}
          className="w-full resize-y rounded-md bg-black/25 p-2" rows={4} maxLength={panel === "goal" ? 1000 : 4000} />
      </>}
      {status && <p role="status">{status}</p>}
      <div className="flex justify-end gap-2">
        <button className={button} onClick={onClose}>Close</button>
        {panel === "goal" && <button className={button} disabled={!goal && !text.trim()}
          onClick={() => onSetGoal(text.trim())}>{text.trim() ? "Pin goal" : "Clear goal"}</button>}
        {panel === "feedback" && <button className={button} disabled={!text.trim()}
          onClick={async () => {
            try { await navigator.clipboard.writeText(text); report("Copied feedback."); }
            catch { report("Select the text and copy it manually."); }
          }}>Copy feedback</button>}
      </div>
    </dialog>
  );
}
