import { useEffect, useRef, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import type { Thread } from "@repo/platform-protocol";

type Reviews = Awaited<ReturnType<AppServerClient["localReviews"]>>;
const recipient = "(codex|luna|claude(?: code)?|open ?code|deepseek(?: free)?)";

export function reviewCommand(input: string) {
  const text = input.trim().toLowerCase().replace(/^please +/, "").replace(/[.!?]$/, "");
  if (/^(?:show |check )?(?:review(?:er)?s? status|status of (?:the )?reviews)$/.test(text))
    return { action: "list" as const };
  const control = new RegExp("^(cancel|stop|retry) " + recipient + "(?:['’]s)?(?: review)?$").exec(text);
  const ask = new RegExp("^ask " + recipient + " to recheck (?:this|that|the|its) (?:findings?|patch|review)$").exec(text);
  const name = control?.[2] ?? ask?.[1];
  if (!name) return;
  return {
    action: ask ? "recheck" as const : control?.[1] === "retry" ? "retry" as const : "cancel" as const,
    name: name.replace("claude code", "claude").replace("open code", "opencode").replace(" free", ""),
  };
}

export function useReviewCommands(client: AppServerClient, thread: Thread, active: boolean, busy: boolean) {
  const [state, setState] = useState<{ thread: string; reviews: Reviews; message?: string }>();
  const sequence = useRef(0);
  const scope = { workspaceId: thread.workspaceId, threadId: thread.id };
  const rows = state?.thread === thread.id ? state.reviews : [];
  const outstanding = !busy && rows.some(t => t.delivery === "waiting");
  useEffect(() => {
    if (!active || busy) return;
    const current = ++sequence.current;
    const refresh = () => client.localReviews({ threadId: thread.id, workspaceId: thread.workspaceId, action: "list" })
      .then(reviews => {
        if (current === sequence.current) setState({ thread: thread.id, reviews });
      }).catch(() => {
        if (current === sequence.current) setState(undefined);
      });
    void refresh();
    const timer = outstanding ? window.setInterval(() => { void refresh(); }, 4000) : undefined;
    return () => { sequence.current++; window.clearInterval(timer); };
  }, [client, thread.id, thread.workspaceId, active, busy, outstanding]);

  async function send(command: NonNullable<ReturnType<typeof reviewCommand>>) {
    const current = ++sequence.current;
    let reviews = await client.localReviews({ ...scope, action: "list" });
    if (current !== sequence.current) throw new Error("The active conversation changed.");
    const parent = reviews.at(-1)?.parent;
    const latest = new Map(reviews.filter(t => t.parent === parent).map(t => [t.harness, t]));
    if (command.action !== "list") {
      const target = [...latest.values()].filter(t => t.harness === command.name ||
        (command.name === "luna" && t.harness === "codex" && /-luna$/i.test(t.model)) ||
        (command.name === "deepseek" && t.harness === "opencode" && /^(opencode\/)?deepseek-.*-free$/i.test(t.model)));
      if (target.length !== 1) throw new Error("No matching reviewer on the last patch.");
      if (busy && command.action !== "cancel") throw new Error("Wait for the lead to finish before requesting another review.");
      reviews = await client.localReviews({ ...scope, action: command.action, id: target[0]!.id });
    }
    const message = command.action === "list" ? [...latest.values()].map(t => t.model + " · " + t.state).join("  /  ") ||
      "No saved patch reviews yet." : command.action === "cancel" ? "Cancellation requested." : undefined;
    if (current === sequence.current) setState({ thread: thread.id, reviews, ...(message ? { message } : {}) });
  }

  return { send, message: state?.thread === thread.id ? state.message : undefined,
    results: (parent: string) => !busy && active && rows.filter(t => t.parent === parent && t.result)
      .map(t => <ReviewResult key={t.id} task={t} acknowledge={() =>
        client.localReviews({ ...scope, action: "ack", id: t.id })} />) };
}

function ReviewResult({ task, acknowledge }: { task: Reviews[number]; acknowledge: () => Promise<Reviews> }) {
  const sent = useRef(false);
  useEffect(() => {
    if (task.delivery !== "pending" || sent.current) return;
    sent.current = true;
    void acknowledge().catch(() => { sent.current = false; });
  }, [task.delivery, acknowledge]);
  return <div className="my-2 whitespace-pre-wrap break-words text-sm">
    <strong>{task.harness} · {task.model} · {task.state}</strong>{"\n"}{task.result}
  </div>;
}
