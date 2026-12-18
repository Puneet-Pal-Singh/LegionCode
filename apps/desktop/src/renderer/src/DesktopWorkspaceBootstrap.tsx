import {
  ChatErrorNotice,
  ClientShellLoading,
  ConversationHero,
} from "@legioncode/client-ui";
import type { AppServerClient, LocalTurnConfigurationOptions } from "@legioncode/sdk";
import type { AppServerInitializeResponse, LocalWorkspaceGrant } from "@repo/platform-protocol";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FolderOpen } from "lucide-react";

type BootstrapClient = AppServerClient;

export type DesktopWorkspaceBootstrapState =
  | { status: "idle" | "connecting" | "loading" | "ready" }
  | { status: "error"; phase: "initialize" | "workspace"; message: string };

interface BootstrapOptions {
  client: BootstrapClient | null;
  environmentReady: boolean;
  scope: { current: number };
  commandActive: { current: boolean };
  pickerOpen: boolean;
  onScopeReset: () => void;
  onReadStart: () => void;
  onWorkspaceReady: () => void;
  onWorkspaceUnavailable: () => void;
  onInitializeError: () => void;
}

interface ReadRequest {
  client: BootstrapClient;
  scope: number;
}

/** Owns Desktop bootstrap reads and delivery state; grants remain SDK/server results. */
export function useDesktopWorkspaceBootstrap(options: BootstrapOptions) {
  const latest = useRef(options);
  latest.current = options;
  const activeRead = useRef<ReadRequest | null>(null);
  const context = useRef<{ client: BootstrapClient | null; ready: boolean }>({
    client: null,
    ready: false,
  });
  const [sdkReady, setSdkReady] = useState(false);
  const [initialization, setInitialization] = useState<{
    client: AppServerClient;
    environmentId: NonNullable<AppServerInitializeResponse["environmentId"]>;
  } | null>(null);
  const [configurationOptions, setConfigurationOptions] = useState<LocalTurnConfigurationOptions | null>(null);
  const [workspace, setWorkspace] = useState<LocalWorkspaceGrant | null>(null);
  const [state, setState] = useState<DesktopWorkspaceBootstrapState>({ status: "idle" });
  const stateRef = useRef(state);

  const publish = useCallback((next: DesktopWorkspaceBootstrapState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const isCurrent = useCallback((request: ReadRequest): boolean =>
    activeRead.current === request &&
    latest.current.client === request.client &&
    latest.current.environmentReady &&
    latest.current.scope.current === request.scope,
  []);

  const readWorkspace = useCallback(async (request: ReadRequest): Promise<void> => {
    if (!isCurrent(request)) return;
    publish({ status: "loading" });
    setWorkspace(null);
    latest.current.onReadStart();
    let nextWorkspace: LocalWorkspaceGrant | null;
    try {
      nextWorkspace = await request.client.getWorkspaceGrant();
    } catch {
      if (!isCurrent(request)) return;
      setWorkspace(null);
      publish({ status: "error", phase: "workspace", message: "The local workspace grant could not be loaded." });
      latest.current.onWorkspaceUnavailable();
      activeRead.current = null;
      return;
    }
    if (!isCurrent(request)) return;
    setWorkspace(nextWorkspace);
    publish({ status: "ready" });
    activeRead.current = null;
    if (nextWorkspace?.readiness === "ready") latest.current.onWorkspaceReady();
    else latest.current.onWorkspaceUnavailable();
  }, [isCurrent, publish]);

  const initialize = useCallback(() => {
    const current = latest.current;
    activeRead.current = null;
    context.current = { client: current.client, ready: current.environmentReady };
    setSdkReady(false);
    setInitialization(null);
    setConfigurationOptions(null);
    setWorkspace(null);
    current.onScopeReset();
    if (!current.client || !current.environmentReady) {
      publish({ status: "idle" });
      return;
    }
    const request: ReadRequest = { client: current.client, scope: current.scope.current };
    activeRead.current = request;
    publish({ status: "connecting" });
    void request.client.initialize().then((initialized) => {
      if (!isCurrent(request)) return;
      setInitialization(initialized.environment === "local" && initialized.environmentId
        ? { client: request.client, environmentId: initialized.environmentId }
        : null);
      setConfigurationOptions(initialized.localTurnConfiguration ?? null);
      setSdkReady(true);
      void readWorkspace(request);
    }).catch(() => {
      if (!isCurrent(request)) return;
      activeRead.current = null;
      publish({ status: "error", phase: "initialize", message: "The local Desktop connection could not be initialized." });
      latest.current.onInitializeError();
    });
  }, [isCurrent, publish, readWorkspace]);

  useEffect(() => {
    initialize();
    return () => {
      // Discard late UI delivery; the transport/runtime still owns any pending resource.
      activeRead.current = null;
    };
  }, [options.client, options.environmentReady, initialize]);

  const retry = useCallback(() => {
    const current = latest.current;
    const failed = stateRef.current;
    if (failed.status !== "error" || activeRead.current || !current.client ||
        !current.environmentReady || current.commandActive.current || current.pickerOpen) return;
    if (failed.phase === "initialize") {
      initialize();
      return;
    }
    const request: ReadRequest = { client: current.client, scope: current.scope.current };
    activeRead.current = request;
    void readWorkspace(request);
  }, [initialize, readWorkspace]);

  const acceptWorkspace = useCallback((next: LocalWorkspaceGrant | null) => {
    // Successful explicit grant/revoke supersedes any older bootstrap response.
    activeRead.current = null;
    setWorkspace(next);
    publish({ status: "ready" });
  }, [publish]);

  const contextMatches = context.current.client === options.client &&
    context.current.ready === options.environmentReady;
  const visibleState: DesktopWorkspaceBootstrapState = contextMatches
    ? state
    : { status: options.client && options.environmentReady ? "connecting" : "idle" };
  return {
    sdkReady: contextMatches && sdkReady,
    initialization: contextMatches && sdkReady && initialization?.client === options.client
      ? initialization
      : null,
    configurationOptions: contextMatches ? configurationOptions : null,
    workspace: contextMatches ? workspace : null,
    state: visibleState,
    retry,
    acceptWorkspace,
  };
}

export function DesktopWorkspaceBootstrapHero({
  workspace,
  pendingProjectName,
  state,
  threadLoadState,
  threadError,
  onRetryThreads,
  onChoose,
  onRetry,
  onRetryRetainedSelection,
  canRetry,
  showProjectChip = true,
  children,
}: {
  workspace: LocalWorkspaceGrant | null;
  pendingProjectName?: string | null;
  state: DesktopWorkspaceBootstrapState;
  threadLoadState: "loading" | "ready" | "error";
  threadError: string | null;
  onRetryThreads: () => void;
  onChoose: () => void;
  onRetry: () => void;
  onRetryRetainedSelection?: () => void;
  canRetry: boolean;
  showProjectChip?: boolean;
  children?: ReactNode;
}) {
  if (pendingProjectName && state.status === "ready") {
    if (!canRetry) return <BootstrapLoading label="Checking project access" />;
    return (
      <section className="m-auto flex max-w-md flex-col items-center px-6 py-8 text-center" aria-live="polite">
        <FolderOpen size={30} strokeWidth={1.5} className="mb-4 text-zinc-400" aria-hidden="true" />
        <h1 className="text-lg font-medium tracking-tight [overflow-wrap:anywhere]">
          {onRetryRetainedSelection ? "Check access to" : "Reconnect"} {pendingProjectName}
        </h1>
        <p className="mt-2 text-sm text-zinc-400">
          {onRetryRetainedSelection ? "LegionCode couldn’t verify project access." :
            "Choose the original project folder to continue with your saved chats."}
        </p>
        {threadError && <p role="alert" className="mt-2 text-sm text-red-400">{threadError}</p>}
        <button type="button" onClick={onRetryRetainedSelection ?? onChoose}
          className="mt-5 rounded-lg bg-zinc-100 px-4 py-2 text-sm font-medium text-zinc-950 hover:bg-white">
          {onRetryRetainedSelection ? "Retry" : "Choose folder"}
        </button>
      </section>
    );
  }
  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6 sm:py-4">
    <ConversationHero projectName={workspace?.displayName} onProjectClick={onChoose} showProjectChip={showProjectChip}>
      {state.status === "connecting" || state.status === "loading" ? (
        <BootstrapLoading label={state.status === "connecting" ? "Connecting Desktop" : "Restoring workspace access"} />
      ) : state.status === "error" ? (
        <ChatErrorNotice
          message={state.message}
          remediation="Try loading the saved workspace again."
          actionLabel="Retry"
          onOpen={canRetry ? onRetry : undefined}
        />
      ) : onRetryRetainedSelection ? (
        <ChatErrorNotice
          message="Project access could not be confirmed."
          actionLabel="Retry"
          onOpen={canRetry ? onRetryRetainedSelection : undefined}
        />
      ) : workspace?.readiness === "ready" && (threadError || threadLoadState === "error") ? (
        <ChatErrorNotice
          message={threadError ?? "The local task list could not be loaded."}
          remediation={threadError ? "Select an existing task or use New task to try again." : "Try loading the project's tasks again."}
          actionLabel="Retry"
          onOpen={!threadError && canRetry ? onRetryThreads : undefined}
        />
      ) : workspace?.readiness === "ready" && threadLoadState === "loading" ? (
        <BootstrapLoading label="Loading conversation" />
      ) : null}
      {children}
    </ConversationHero>
    </div>
  );
}

function BootstrapLoading({ label }: { label: string }) {
  return (
    <div className="my-3 [&>.lc-client-screen]:!h-auto [&>.lc-client-screen]:!w-full [&>.lc-client-screen]:!bg-transparent">
      <ClientShellLoading label={label} />
    </div>
  );
}
