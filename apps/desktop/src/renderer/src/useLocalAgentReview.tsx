import type { AppServerClient } from "@legioncode/sdk";
import type {
  HarnessNextSelection, HarnessSelectionResponse, Thread,
} from "@repo/platform-protocol";
import { useEffect, useMemo, useState } from "react";
import { requestedReviews, resolveReviewers } from "./devicePatchReviewTargets";
import { selectionKey, useDesktopAgentModels } from "./useDesktopAgentModels";

interface Input {
  client: AppServerClient;
  thread: Thread;
  selection: HarnessSelectionResponse | null;
  draft: string;
  busy: boolean;
}

export function useLocalAgentReview({
  client, thread, selection, draft, busy,
}: Input): (() => HarnessNextSelection[]) | undefined {
  const saved = !busy && thread.status === "active" && selection?.threadId === thread.id &&
    selection.sessionId === thread.id && selection.workspaceId === thread.workspaceId ? selection : null;
  const destination = saved?.selection;
  const reviewers = destination?.harness === "codex" ? requestedReviews(draft) : [];
  const active = reviewers.length ? saved : null;

  const [revision, refresh] = useState(0);
  const catalogScope = useMemo(() => active && { ...active }, [active, client]);
  const catalog = useDesktopAgentModels(client, catalogScope, revision);
  useEffect(() => {
    if (!active) return;
    const check = () => refresh(value => value + 1);
    window.addEventListener("focus", check);
    return () => window.removeEventListener("focus", check);
  }, [active]);

  if (!active || !destination) return;
  return () => {
    const lead = catalog.choices.find(item => selectionKey(item.selection) === selectionKey(destination));
    if (!lead || catalog.reason) throw new Error("Could not verify the selected Codex account.");
    if (reviewers.some(({ kind }) => kind === "codex"))
      throw new Error("Choose a different reviewer for a Codex build.");
    return resolveReviewers(reviewers, catalog.choices.map(({ selection }) => ({
      selection, name: selection.modelId,
    })));
  };
}
