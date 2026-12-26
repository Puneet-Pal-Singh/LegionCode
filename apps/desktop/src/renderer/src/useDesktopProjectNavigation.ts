import type { AppServerClient } from "@legioncode/sdk";
import { samePollSnapshot } from "./samePollSnapshot";
import type { LocalWorkspaceProjectsResponse, Thread, ThreadId, WorkspaceId } from "@repo/platform-protocol";
import { useCallback, useEffect, useRef, useState } from "react";

export type DesktopProjectIntent = {
  readonly workspaceId: WorkspaceId;
  readonly action: { readonly kind: "create" } | { readonly kind: "open"; readonly threadId: ThreadId };
};

/** Canonical navigation read plus volatile picker intent, never a project registry/grant. */
export function useDesktopProjectNavigation(input: {
  client: Pick<AppServerClient, "listLocalWorkspaceProjects"> | null;
  enabled: boolean;
  revision: string | null;
}) {
  const [navigation, setNavigation] = useState<LocalWorkspaceProjectsResponse | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [intent, setIntent] = useState<DesktopProjectIntent | null>(null);
  const currentIntent = useRef(intent);
  const request = useRef(0);
  const context = useRef(input);
  context.current = input;

  const refresh = useCallback(async (quiet = false): Promise<void> => {
    if (!input.client || !input.enabled) return;
    const id = ++request.current;
    if (!quiet) setStatus(current => current === "error" ? "loading" : current);
    try {
      const result = await input.client.listLocalWorkspaceProjects();
      if (id !== request.current || context.current.client !== input.client || !context.current.enabled) return;
      setNavigation((current) => samePollSnapshot(current, result) ? current : result);
      setStatus("ready");
    } catch {
      if (id !== request.current || context.current.client !== input.client || !context.current.enabled) return;
      if (!quiet) setStatus("error");
    }
  }, [input.client, input.enabled]);

  useEffect(() => {
    setNavigation(null);
    setStatus("loading");
    return () => { request.current += 1; };
  }, [input.client, input.enabled]);

  useEffect(() => { void refresh(); }, [refresh, input.revision]);

  const hasWorkingChats = navigation?.threads.some((thread) => thread.activity && "blocking" in thread.activity);
  useEffect(() => {
    if (!hasWorkingChats) return;
    let active = true;
    let refreshing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      if (!active || refreshing || document.hidden) return;
      refreshing = true;
      await refresh(true);
      refreshing = false;
      if (active && !document.hidden) timer = setTimeout(poll, 2000);
    };
    const onVisibilityChange = () => {
      clearTimeout(timer);
      if (!document.hidden) void poll();
    };
    if (!document.hidden) timer = setTimeout(poll, 2000);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      active = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [hasWorkingChats, refresh]);

  const capture = useCallback((next: DesktopProjectIntent) => {
    currentIntent.current = next;
    setIntent(next);
    return next;
  }, []);
  const clear = useCallback((expected?: DesktopProjectIntent) => {
    if (expected && currentIntent.current !== expected) return;
    currentIntent.current = null;
    setIntent(null);
  }, []);

  // Apply only the receipt. A bulk review must not replay every project after each chat.
  const applyReview = useCallback((updated: Thread) => {
    if (context.current.client !== input.client || !context.current.enabled) return;
    request.current += 1;
    setNavigation(current => current && ({
      ...current,
      threads: current.threads.map(thread => thread.id === updated.id && thread.workspaceId === updated.workspaceId
        ? { ...thread, activityReview: updated.activityReview }
        : thread),
    }));
  }, [input.client]);

  return { navigation, status, refresh, applyReview, intent, currentIntent, capture, clear };
}
