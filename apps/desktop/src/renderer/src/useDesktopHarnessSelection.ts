import { AppServerClientError, type AppServerClient } from "@legioncode/sdk";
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

type Owner = { scope: SelectionScope; view: View; retryTimer?: number };

const inactive: View = {
  state: "inactive", selection: null, changing: false, changeError: null,
};
const loading: View = { ...inactive, state: "loading" };

function canRetryRead(error: unknown) {
  if (!(error instanceof AppServerClientError)) return false;
  if (error.code === "transport") return true;
  return error.code === "server_error" && error.serverCode === "server_unavailable" &&
    error.serverError?.retryable !== false;
}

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

  const read = useCallback(async function read(owner: Owner, changeError: string | null = null, retry = true) {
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
    } catch (error) {
      if (currentOwner.current !== owner) return;
      if (retry && canRetryRead(error)) {
        // A cold workspace can outlast the local transport deadline. Only replay the read.
        owner.retryTimer = window.setTimeout(() => void read(owner, changeError, false), 500);
        return;
      }
      publish(owner, { state: "unavailable", selection: null, changing: false, changeError });
    }
  }, [publish]);

  useLayoutEffect(() => {
    if (!scope) return;
    const owner: Owner = { scope, view: loading };
    currentOwner.current = owner;
    // Let a synchronous remount retire this owner before starting workspace authorization.
    queueMicrotask(() => void read(owner));
    return () => {
      window.clearTimeout(owner.retryTimer);
      currentOwner.current = null;
    };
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
