import { useState } from "react";
import { reviewedHandoffMessagesSchema, type HandoffMessage } from "@legioncode/sdk";
import { useProjectNavigation } from "./DesktopProjectNavigation";

/** Saving a read-only copy is separate from preparing an in-memory Cloud draft. */
export function WebHandoffReview({ workspaceId, carried }: {
  workspaceId: string;
  carried: readonly HandoffMessage[];
}) {
  const { cloud } = useProjectNavigation();
  const { metadataClient, accountId } = cloud;
  const project = cloud.sessions.workspaces.find(item => item.workspace.id === workspaceId);
  const [id] = useState(() => crypto.randomUUID());
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const messages = carried.filter(entry => entry.role !== "activity").map(({ role, text }) => ({ role, text }));
  if (!project || !accountId || !metadataClient || !messages.length) return null;
  const checked = reviewedHandoffMessagesSchema.safeParse(messages);
  async function save() {
    if (!checked.success || !metadataClient || !accountId || state === "saving" || state === "saved") return;
    setState("saving");
    try {
      await metadataClient.reviewedHandoffs({ action: "save", id, owner: accountId, workspaceId, messages: checked.data });
      setState("saved");
    } catch {
      setState("error");
    }
  }
  return <details className="rounded-lg border ui-muted-divider p-3">
    <summary className="cursor-pointer">Share a read-only copy on Web</summary>
    <p className="my-2 text-xs text-zinc-400">
      Only the text below will be saved to your account in {project.repository.fullName}. Check for private information before sharing.
    </p>
    <div className="max-h-48 space-y-3 overflow-y-auto text-xs">
      {messages.map(({ role, text }, index) => <div key={index}>
        <strong>{role === "user" ? "You" : "Assistant"}</strong>
        <p className="whitespace-pre-wrap break-words">{text}</p>
      </div>)}
    </div>
    {!checked.success ? <p role="alert">This selection may contain private data or exceed the sharing limit. Choose less history.</p> :
      state === "saved" ? <p role="status">Saved. Open Handoff in this project on Web.</p> :
        <button type="button" className="mt-3 rounded-full bg-zinc-800 px-3 py-1.5 hover:bg-zinc-700 disabled:opacity-50"
          disabled={state === "saving"} onClick={save}>{state === "saving" ? "Saving…" : "Save read-only copy"}</button>}
    {state === "error" && <p role="alert">Couldn’t confirm the save. Check Handoff on Web before retrying.</p>}
  </details>;
}
