import { useEffect, useRef, useState } from "react";
import { createAppServerLifecycleClient, iterateLocalThreadHistory, replayConversationLifecycleProjection,
  type AppServerClient } from "@legioncode/sdk";
import type { EventCursor, Thread, TurnAdmission } from "@repo/platform-protocol";
import { assertDesktopAdmissionScope } from "./desktop-conversation-history";

async function exportSession(client: AppServerClient, thread: Thread, signal: AbortSignal) {
  const lifecycleClient = createAppServerLifecycleClient(client);
  const scope = "local/" + thread.id;
  const lines: string[] = [];
  const snapshots: { turn: string; patch: string }[] = [];
  const seen = new Set<string>();
  let afterCursor: EventCursor | undefined, size = 0;
  do {
    const admissions: TurnAdmission[] = [];
    const prompts = new Map<string, string[]>();
    let next: EventCursor | undefined;
    for await (const page of iterateLocalThreadHistory(client, {
      workspaceId: thread.workspaceId, threadId: thread.id, afterCursor, limit: 20,
    }, { signal })) {
      for (const admission of page.admissions) {
        assertDesktopAdmissionScope(admission, thread);
        if (seen.has(admission.turn.id)) throw new Error("History changed");
        seen.add(admission.turn.id);
        admissions.push(admission);
      }
      next ??= page.nextCursor ?? undefined;
      for (const message of page.messages) {
        const identity = message.data?.metadata?.canonicalIdentity as { turnId?: string } | undefined;
        const key = identity?.turnId;
        if (!key || !admissions.some(item => item.turn.id === key)) throw new Error("Missing turn");
        const text = typeof message.content === "string" ? message.content : message.content.flatMap(part =>
          part && typeof part === "object" && "text" in part && typeof part.text === "string" ? [part.text] : []).join("\n");
        prompts.set(key, [...(prompts.get(key) ?? []), text]);
      }
    }
    for (const admission of admissions) {
      const turnId = admission.turn.id;
      const result = await replayConversationLifecycleProjection({ turnId, lifecycleClient, signal });
      if (!result?.terminal || result.turnId !== turnId || (result.runtimeAttempt &&
        (result.runtimeAttempt.threadId !== thread.id || result.runtimeAttempt.runAttemptId !== admission.runAttemptId)))
        throw new Error("Turn not settled");
      const line = JSON.stringify({ turnId, state: result.terminal.state, prompts: prompts.get(turnId) ?? [],
        reply: result.assistantText || result.terminal.content });
      const patch = result.turnDiff?.patch;
      size += new TextEncoder().encode(line + "\n").byteLength + (patch ? new TextEncoder().encode(patch).byteLength : 0);
      if (size > 16000000) throw new Error("Session too large");
      lines.push(line);
      if (patch && result.turnDiff?.turnId === turnId) snapshots.push({ turn: turnId, patch });
    }
    if (!admissions.length && next) throw new Error("History did not advance");
    afterCursor = next;
  } while (afterCursor);
  if (!lines.length) throw new Error("No settled turns");
  for (const snapshot of snapshots) {
    signal.throwIfAborted();
    await window.desktop.storage({ action: "save", thread: scope, message: snapshot.turn,
      kind: "snapshot", name: "Changes.patch", content: snapshot.patch });
  }
  signal.throwIfAborted();
  await window.desktop.storage({ action: "save", thread: scope, message: "history",
    kind: thread.status === "archived" ? "archived" : "session", name: "Session.jsonl",
    content: lines.join("\n") + "\n", reveal: true });
  return lines.length;
}

export function LocalSessionExport({ client, refresh }: { client: AppServerClient; refresh: () => void }) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [id, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => {
    let active = true;
    void client.listLocalWorkspaceProjects().then(({ threads }) => {
      // The project list contains the last activity, not a full runtime summary.
      if (active) setThreads(threads.filter(thread => thread.activity
        ? "outcome" in thread.activity
        : Boolean(thread.lastTerminalTurnId || thread.activeLeafItemId)));
    }, () => { if (active) setStatus("Couldn’t load Local chats."); });
    return () => { active = false; };
  }, [client]);
  useEffect(() => () => controller.current?.abort(), [client]);
  const selected = threads.find(thread => thread.id === id);
  return <div className="my-4">
    <h3 className="font-medium">Export a Local chat</h3>
    <p className="lc-settings-note">Save prompts and replies as JSONL, plus available turn patches. These private copies remain after you delete a chat.</p>
    <div className="mt-2 flex items-center gap-2">
      <select aria-label="Local chat to export" value={id} disabled={busy} onChange={event => select(event.target.value)}
        className="ui-control-surface min-w-0 flex-1 rounded-md px-2 py-1.5 text-sm">
        <option value="">Select a saved chat</option>
        {threads.map(thread => <option key={thread.id} value={thread.id}>
          {thread.status === "archived" ? "Archived · " : ""}{thread.title} · {new Date(thread.updatedAt).toLocaleString()}
        </option>)}
      </select>
      <button className="lc-key-action" disabled={!selected || busy} onClick={async () => {
        if (!selected) return;
        setBusy(true);
        setStatus("");
        try {
          controller.current = new AbortController();
          const count = await exportSession(client, selected, controller.current.signal);
          controller.current.signal.throwIfAborted();
          setStatus("Exported " + count + (count === 1 ? " turn." : " turns."));
          refresh();
        } catch { setStatus("Couldn’t export this chat. Check saved history, storage permissions and the 16 MB limit."); }
        finally { setBusy(false); }
      }}>{busy ? "Exporting…" : "Export"}</button>
    </div>
    {status && <p role="status" className="lc-settings-note">{status}</p>}
  </div>;
}
