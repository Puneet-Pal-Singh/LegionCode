import type { AppServerClient } from "@legioncode/sdk";
import type {
  HarnessSelectionReadRequest,
  HarnessSelectionResponse,
  Thread,
} from "@repo/platform-protocol";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

type View = { changeError: string | null } & (
  | { state: "inactive" | "loading" | "unavailable"; selection: null; changing: false }
  | { state: "ready"; selection: HarnessSelectionResponse; changing: boolean }
);

type SelectionScope = {
  client: AppServerClient;
  query: HarnessSelectionReadRequest;
};

type Owner = { scope: SelectionScope; view: View };

const inactive: View = {
  state: "inactive", selection: null, changing: false, changeError: null,
};
const loading: View = { ...inactive, state: "loading" };

function matchesScope(response: HarnessSelectionResponse, scope: HarnessSelectionReadRequest) {
  return response.environmentId === scope.environmentId &&
    response.workspaceId === scope.workspaceId &&
    response.threadId === scope.threadId &&
    response.sessionId === scope.sessionId &&
    Number.isSafeInteger(response.revision) && response.revision >= 0;
}

/** Use the Local App Server's saved selection for this exact active Thread. */
export function useDesktopHarnessSelection(
  client: AppServerClient,
  thread: Thread,
  environmentId: string | null,
  enabled: boolean,
) {
  const { id: threadId, workspaceId, status } = thread;
  const scope = useMemo<SelectionScope | null>(() =>
    enabled && environmentId && status === "active"
      ? { client, query: { environmentId, workspaceId, threadId, sessionId: threadId } }
      : null,
    [client, enabled, environmentId, status, threadId, workspaceId],
  );
  const currentOwner = useRef<Owner | null>(null);
  const [presented, present] = useState<{ scope: SelectionScope; view: View } | null>(null);

  const publish = useCallback((owner: Owner, view: View) => {
    if (currentOwner.current !== owner) return;
    owner.view = view;
    present({ scope: owner.scope, view });
  }, []);

  const read = useCallback(async (owner: Owner, changeError: string | null = null) => {
    if (currentOwner.current !== owner) return;
    publish(owner, { state: "loading", selection: null, changing: false, changeError });
    try {
      const { client, query } = owner.scope;
      const selection = await client.readHarnessSelection(query);
      if (!matchesScope(selection, query)) throw new Error("Harness selection scope changed");
      publish(owner, {
        state: "ready",
        selection,
        changing: false,
        changeError: selection.selection === null ? null : changeError,
      });
    } catch {
      publish(owner, { state: "unavailable", selection: null, changing: false, changeError });
    }
  }, [publish]);

  useLayoutEffect(() => {
    if (!scope) return;
    const owner = { scope, view: loading };
    currentOwner.current = owner;
    void read(owner);
    return () => { currentOwner.current = null; };
  }, [read, scope]);

  const refresh = useCallback(() => {
    const owner = currentOwner.current;
    if (!owner || owner.scope !== scope || owner.view.changing || owner.view.state === "loading") return;
    void read(owner);
  }, [read, scope]);

  const selectNative = useCallback(async () => {
    const owner = currentOwner.current;
    if (!owner || owner.scope !== scope || owner.view.state !== "ready" || owner.view.changing) return;
    const saved = owner.view.selection;
    if (saved.selection === null) return;

    publish(owner, { ...owner.view, changing: true, changeError: null });
    try {
      const revision = saved.revision + 1;
      if (!Number.isSafeInteger(revision)) throw new Error("Harness selection revision exhausted");
      const { client, query } = owner.scope;
      const selection = await client.selectHarness({
        ...query,
        expectedRevision: saved.revision,
        clientCommandId: crypto.randomUUID(),
        selection: null,
      });
      if (!matchesScope(selection, query) || selection.revision !== revision || selection.selection !== null) {
        throw new Error("Harness selection change could not be confirmed");
      }
      publish(owner, { state: "ready", selection, changing: false, changeError: null });
    } catch {
      await read(owner, "Could not confirm the switch to LegionCode Native. Check the saved selection before sending.");
    }
  }, [publish, read, scope]);

  const view = presented && presented.scope === scope ? presented.view : scope ? loading : inactive;
  return { ...view, refresh, selectNative };
}
