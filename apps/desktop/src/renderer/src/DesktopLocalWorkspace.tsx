import { useDesktopBrowserDraft } from "./DesktopBrowserDraft";
import {
  ClientShell,
  ClientShellLoading,
  readDevicePreferences,
  getInitialRightSidebarWidth,
  clampRightSidebarWidth,
  EnvironmentSummaryMenu,
  WorkspaceReviewControls,
  WorkspaceFrame,
  WorkspaceSummaryLayout,
  WorkspaceTopBar,
  type SettingsSection,
  useChatImageAttachmentDraft,
} from "@legioncode/client-ui";
import { AppServerClientError, createAppServerClient, type AppServerClient } from "@legioncode/sdk";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppServerEnvironmentSnapshot } from "@repo/platform-protocol";
import type { Thread } from "@repo/platform-protocol";

import type {
  DesktopBuildInfo,
  WorkspaceSelection,
} from "../../shared/desktop-api";
import { DesktopLocalPublicationReplySchema } from "../../shared/local-publication";
import { DesktopSidebar } from "./DesktopSidebar";
import { useDesktopWorkspacePicker } from "./useDesktopWorkspacePicker";
import { acquireDesktopWorkspaceAccess, type DesktopWorkspaceAccessSource } from "./desktop-workspace-access";
import { desktopWorkspaceAvailability } from "./desktop-workspace-availability";
import type { DesktopHostedAccountControls } from "./useDesktopHostedAccount";
import { DesktopRightPanel, type OpenLocalAgent } from "./DesktopRightPanel";
import { DesktopWorkspaceFilesMount } from "./DesktopWorkspaceFilesMount";
import { DesktopConversation } from "./DesktopConversation";
import { DesktopComposer } from "./DesktopComposer";
import { DesktopComposerWorkspaceBar } from "./DesktopComposerWorkspaceBar";
import { DesktopLinkedWorktreePicker } from "./DesktopLinkedWorktreePicker";
import { useDesktopProjectNavigation, type DesktopProjectIntent } from "./useDesktopProjectNavigation";
import { useDesktopComposerDraft } from "./useDesktopComposerDraft";
import { useDesktopPendingTitleProjectionRefresh } from "./useDesktopPendingTitleProjectionRefresh";
import { DesktopWorkspaceReview } from "./DesktopWorkspaceReview";
import type { DesktopReviewSource } from "./DesktopReviewPresentation";
import { DesktopSavedCommitDialog, type DesktopSavedPublication } from "./DesktopSavedCommitDialog";
import { useDesktopSavedReviewSelection, type DesktopSavedReviewTurn } from "./useDesktopSavedReviewSelection";
import { DesktopWorkspaceBootstrapHero, useDesktopWorkspaceBootstrap } from "./DesktopWorkspaceBootstrap";
import { useDesktopPickerHarnesses } from "./useDesktopPickerHarnesses";

type ThreadLoadState = "loading" | "ready" | "error";

const DesktopSettingsDialog = lazy(async () => ({
  default: (await import("./DesktopSettingsDialog")).DesktopSettingsDialog,
}));

const localPublication: DesktopSavedPublication = {
  async publish(receipt, input) {
    const result = DesktopLocalPublicationReplySchema.parse(await window.desktop.request({
      type: "publish-reviewed-commit",
      turnId: receipt.turnId,
      artifactId: receipt.artifactId,
      commitSha: receipt.commitSha,
      ...input,
    }));
    if (result.status === "available") throw new Error("The publish result was not recognized");
    return result;
  },
  async reconcile(operationId) {
    const result = DesktopLocalPublicationReplySchema.parse(await window.desktop.request({
      type: "reconcile-local-publication", operationId,
    }));
    if (result.status === "available") throw new Error("The publication check result was not recognized");
    return result;
  },
};

function unboundReviewDraftScope(workspace: { workspaceId: string; grantedAt: string }) {
  return JSON.stringify(["workspace-review-draft", workspace.workspaceId, workspace.grantedAt]);
}

export function DesktopLocalWorkspace({ build, active = true, onPlacementChange, hostedAccount, nativeOpenRequestId = 0 }: {
  build: DesktopBuildInfo | null;
  active?: boolean;
  onPlacementChange?: (placement: "local" | "cloud") => void;
  hostedAccount?: DesktopHostedAccountControls;
  nativeOpenRequestId?: number;
}): React.JSX.Element {
  const lastNativeOpenRequest = useRef(0);
  const selectionRequest = useRef(0);
  const threadScope = useRef(0);
  const threadListRequest = useRef(0);
  const [environment, setEnvironment] =
    useState<AppServerEnvironmentSnapshot | null>(null);
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [worktreePickerScope, setWorktreePickerScope] = useState<number | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [threadLoadState, setThreadLoadState] =
    useState<ThreadLoadState>("loading");
  const [selectedThread, setSelectedThread] = useState<Thread | null>(null);
  // Keep the harness portal mounted after the first visit, even while hidden.
  const [settingsTarget, setSettingsTarget] = useState<SettingsSection | null>();
  const [providerRevision, setProviderRevision] = useState(0);
  const [commitOpen, setCommitOpen] = useState(false);
  const [localPublicationAvailable, setLocalPublicationAvailable] = useState(false);
  useEffect(() => {
    if (!active || !commitOpen) {
      setLocalPublicationAvailable(false);
      return;
    }
    let current = true;
    void window.desktop.request({ type: "local-publication-status" })
      .then((response) => {
        const status = DesktopLocalPublicationReplySchema.safeParse(response);
        if (current) setLocalPublicationAvailable(status.success && status.data.status === "available");
      }).catch(() => {
        if (current) setLocalPublicationAvailable(false);
      });
    return () => { current = false; };
  }, [active, commitOpen]);
  const [reviewSource, setReviewSource] = useState<{ key: string; value: DesktopReviewSource } | null>(null);
  const [rightPanelOpen, setRightPanelOpen] = useState(
    () => window.matchMedia("(min-width: 1280px)").matches,
  );
  const [rightPanelWidth, setRightPanelWidth] = useState(() => getInitialRightSidebarWidth(window.innerWidth));
  const agentLauncher = useRef<OpenLocalAgent>(null);
  const rightPanelToggleRef = useRef<HTMLButtonElement>(null);
  const [changesRequestId, setChangesRequestId] = useState(0);
  const restoreRightPanelFocus = useRef(false);
  useEffect(() => {
    if (rightPanelOpen || !restoreRightPanelFocus.current) return;
    restoreRightPanelFocus.current = false;
    rightPanelToggleRef.current?.focus();
  }, [rightPanelOpen]);
  const [workspaceBusy, setWorkspaceBusy] = useState(false);
  const workspaceCommand = useRef(false);
  const workspacePickerActive = useRef(false);
  const emptyDraftRequest = useRef<string | null>(null);
  const creatingThread = useRef(false);
  const [pendingThreadSelections, setPendingThreadSelections] = useState(0);
  const [newDraftRequested, setNewDraftRequested] = useState(false);
  const drafts = useDesktopComposerDraft();
  const [threadError, setThreadError] = useState<string | null>(null);
  const [retainedSelectionRetry, setRetainedSelectionRetry] = useState<{
    client: AppServerClient;
    scope: number;
    selection: number;
    intent: DesktopProjectIntent;
    source: Extract<DesktopWorkspaceAccessSource, { kind: "retained" }>;
  } | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(
    () => !window.matchMedia("(max-width: 1023px)").matches,
  );
  const appServerClient = useMemo(
    () =>
      build
        ? createAppServerClient({
            clientId: "legioncode-desktop",
            clientVersion: build.version,
            transport: {
              request: (envelope) => window.desktop.request(envelope),
            },
          })
        : null,
    [build?.version],
  );

  const {
    sdkReady,
    initialization,
    configurationOptions: serverTurnConfiguration,
    workspace,
    state: workspaceBootstrapState,
    retry: retryWorkspaceRead,
    acceptWorkspace: setWorkspace,
  } = useDesktopWorkspaceBootstrap({
    client: appServerClient,
    environmentReady: environment?.status === "ready",
    scope: threadScope,
    commandActive: workspaceCommand,
    pickerOpen: workspacePickerOpen,
    onScopeReset: () => {
      setRetainedSelectionRetry(null);
      threadScope.current += 1;
      selectionRequest.current += 1;
      threadListRequest.current += 1;
      setThreads([]);
      setSelectedThread(null);
      setThreadError(null);
      setThreadLoadState("loading");
    },
    onReadStart: () => {
      setRetainedSelectionRetry(null);
      selectionRequest.current += 1;
      threadListRequest.current += 1;
      setThreadError(null);
      setThreadLoadState("loading");
    },
    onWorkspaceReady: () => { void refreshThreads(undefined, false); },
    onWorkspaceUnavailable: () => {
      selectionRequest.current += 1;
      threadListRequest.current += 1;
      setThreads([]);
      setSelectedThread(null);
      setThreadLoadState("ready");
    },
    onInitializeError: () => setThreadLoadState("error"),
  });

  const harnessScope = useMemo(() =>
    sdkReady && initialization?.client === appServerClient &&
    environment?.status === "ready" && environment.kind === "local" &&
    workspace?.readiness === "ready" && workspace.capabilities.includes("git")
      ? {
          client: initialization.client,
          environmentId: initialization.environmentId,
          workspaceId: workspace.workspaceId,
          grantedAt: workspace.grantedAt,
        }
      : null,
    [sdkReady, initialization, appServerClient, environment, workspace],
  );
  const launchAgent = useCallback<OpenLocalAgent>((...args) => agentLauncher.current?.(...args) ?? false, []);
  const pickerHarnesses = useDesktopPickerHarnesses(harnessScope, active && sdkReady, providerRevision, launchAgent);

  const boundDraft = workspace?.readiness === "ready" && sdkReady && selectedThread;
  const draftScope = boundDraft ? `${boundDraft.workspaceId}:${workspace.grantedAt}:${boundDraft.id}` : "welcome";
  const reviewDraftScope = !boundDraft && workspace?.readiness === "ready"
    ? unboundReviewDraftScope(workspace) : draftScope;
  const browserDrafts = useDesktopBrowserDraft(draftScope, reviewDraftScope);
  const imageDraft = useChatImageAttachmentDraft(false, [], { scopeKey: draftScope, viewActive: active });
  const workspaceAvailability = desktopWorkspaceAvailability(environment, workspace, sdkReady, serverTurnConfiguration);
  const turnConfigurationOptions = workspaceAvailability.folderPlan && serverTurnConfiguration
    ? { ...serverTurnConfiguration, modes: ["plan" as const],
        commandExecution: { plan: "unavailable" as const } }
    : serverTurnConfiguration;

  // An admitted Local metadata selection keeps its original custody when the
  // view is hidden. Placement changes cannot discard its server-side result.
  const workspaceAccessContext = useRef({ client: appServerClient, enabled: sdkReady });
  workspaceAccessContext.current = { client: appServerClient, enabled: sdkReady };
  useEffect(() => {
    workspaceAccessContext.current = { client: appServerClient, enabled: sdkReady };
    return () => { workspaceAccessContext.current.enabled = false; };
  }, [appServerClient, sdkReady]);

  const projects = useDesktopProjectNavigation({
    client: appServerClient,
    enabled: sdkReady && (workspaceBootstrapState.status === "ready" || workspaceBootstrapState.status === "error"),
    revision: workspace?.grantedAt ?? null,
  });
  const sidebarThreads = useMemo(() => {
    const metadata = new Map((projects.navigation?.threads ?? []).map((thread) => [thread.id, thread]));
    for (const thread of threads) {
      const navigationActivity = metadata.get(thread.id)?.activity;
      metadata.set(thread.id, navigationActivity ? { ...thread, activity: navigationActivity } : thread);
    }
    return [...metadata.values()];
  }, [projects.navigation, threads]);

  useDesktopPendingTitleProjectionRefresh({
    client: appServerClient,
    enabled: sdkReady && environment?.status === "ready" && environment.kind === "local" &&
      environment.capabilities.includes("thread-management-v1") && threadLoadState === "ready" &&
      !workspaceBusy && !workspacePickerOpen && !projects.intent,
    workspace, threads, generation: threadScope, setThreads, setSelectedThread,
  });

  const reviewScope = useMemo(
    () =>
      appServerClient &&
      sdkReady &&
      environment?.status === "ready" &&
      environment.kind === "local" &&
      workspace?.readiness === "ready" &&
      selectedThread?.workspaceId === workspace.workspaceId
        ? {
            client: appServerClient,
            workspaceId: workspace.workspaceId,
            threadId: selectedThread.id,
            grantedAt: workspace.grantedAt,
            readiness: workspace.readiness,
          }
        : null,
    [
      appServerClient,
      sdkReady,
      environment?.status,
      environment?.kind,
      workspace?.workspaceId,
      workspace?.grantedAt,
      workspace?.readiness,
      selectedThread?.workspaceId,
      selectedThread?.id,
    ],
  );
  const reviewSourceKey = JSON.stringify([workspace?.workspaceId, workspace?.grantedAt, selectedThread?.id]);
  const [latestReview, setLatestReview] = useState<{ key: string; turn: DesktopSavedReviewTurn | null } | null>(null);
  const rememberLatestReview = useCallback((turn: DesktopSavedReviewTurn | null) => {
    setLatestReview((current) => current?.key === reviewSourceKey && current.turn?.turnId === turn?.turnId
      && current.turn?.terminalState === turn?.terminalState ? current : { key: reviewSourceKey, turn });
  }, [reviewSourceKey]);
  const activeReviewSource = reviewSource?.key === reviewSourceKey ? reviewSource.value
    : workspaceAvailability.gitReads ? "branch-changes" : "latest-turn";
  const savedScopeActive = activeReviewSource === "turn-diff" || activeReviewSource === "latest-turn";
  const savedReview = useDesktopSavedReviewSelection(
    reviewScope,
    workspaceAvailability.review && savedScopeActive,
    activeReviewSource === "latest-turn" ? (latestReview?.key === reviewSourceKey ? latestReview.turn : null) : undefined,
  );
  const availableReviewScopes: DesktopReviewSource[] = workspaceAvailability.gitReads
    ? ["branch-changes", "git-changes", "latest-turn"] : ["latest-turn"];
  if (savedReview.manualSelection) availableReviewScopes.push("turn-diff");

  useEffect(() => { setSettingsTarget((target) => target === undefined ? undefined : null); }, [workspace?.workspaceId, workspace?.grantedAt, workspace?.readiness]);
  useEffect(() => { setCommitOpen(false); }, [
    appServerClient, sdkReady, workspace?.workspaceId,
    workspace?.grantedAt, workspace?.readiness,
    selectedThread?.id, savedReview.selection?.turnId,
  ]);

  useEffect(() => {
    const compactLayout = window.matchMedia("(max-width: 1023px)");
    const closeSidebarOnCompact = (event: MediaQueryListEvent): void => {
      if (event.matches) setSidebarOpen(false);
    };
    compactLayout.addEventListener("change", closeSidebarOnCompact);
    return () =>
      compactLayout.removeEventListener("change", closeSidebarOnCompact);
  }, []);

  useEffect(() => {
    void window.desktop.getEnvironment().then(setEnvironment);
    return window.desktop.onEnvironmentStatus(setEnvironment);
  }, []);

  useEffect(() => {
    if (
      !active || !sdkReady ||
      workspace?.readiness !== "ready" ||
      threadLoadState !== "ready" ||
      selectedThread ||
      threadError ||
      pendingThreadSelections > 0 ||
      projects.intent ||
      workspacePickerOpen ||
      workspaceBusy ||
      workspacePickerActive.current
    )
      return;
    const latest = threads.find((thread) => thread.status !== "archived");
    if (latest && !drafts.hasUnboundDraft && !browserDrafts.draft.entries.length && !imageDraft.attachments.length && !imageDraft.isReading && !newDraftRequested) {
      setSelectedThread(latest);
      return;
    }
    const intent = `${workspace.workspaceId}:${workspace.grantedAt}:${threads.map((thread) => thread.id).join(":")}`;
    if (emptyDraftRequest.current === intent) return;
    emptyDraftRequest.current = intent;
    void createThread(undefined, true);
  }, [
    active,
    sdkReady,
    workspace?.workspaceId,
    workspace?.grantedAt,
    workspace?.readiness,
    threadLoadState,
    selectedThread,
    threadError,
    threads,
    drafts.hasUnboundDraft,
    browserDrafts.draft.entries.length,
    imageDraft.attachments.length,
    imageDraft.isReading,
    newDraftRequested,
    pendingThreadSelections,
    projects.intent,
    workspacePickerOpen,
    workspaceBusy,
  ]);

  async function refreshThreads(preferredSelectionId?: string, refreshProjects = true): Promise<void> {
    const scope = threadScope.current;
    const request = ++threadListRequest.current;
    const selection = selectionRequest.current;
    setThreadLoadState("loading");
    try {
      if (!appServerClient) return;
      const nextThreads = await appServerClient.listThreads();
      if (
        scope !== threadScope.current ||
        request !== threadListRequest.current
      )
        return;
      setThreads(nextThreads);
      if (refreshProjects) void projects.refresh();
      setThreadLoadState("ready");
      if (selection === selectionRequest.current) {
        setSelectedThread((current) => {
          const selectionId = preferredSelectionId ?? current?.id;
          return (
            nextThreads.find((thread) => thread.id === selectionId) ?? null
          );
        });
      }
    } catch {
      if (
        scope !== threadScope.current ||
        request !== threadListRequest.current
      )
        return;
      setThreadLoadState("error");
    }
  }

  async function createThread(title?: string, fromUnboundDraft = false, granted = workspace): Promise<void> {
    if (!appServerClient || !sdkReady || granted?.readiness !== "ready" || creatingThread.current) return;
    creatingThread.current = true;
    setPendingThreadSelections((count) => count + 1);
    const scope = threadScope.current;
    const request = ++selectionRequest.current;
    const workspaceId = granted.workspaceId;
    const ticket = fromUnboundDraft ? drafts.captureHandoff() : null;
    setThreadError(null);
    try {
      const created = await appServerClient.createThread(
        title?.trim() || undefined,
        { workspaceId: granted.workspaceId, grantedAt: granted.grantedAt },
      );
      if (scope !== threadScope.current || created.workspaceId !== workspaceId) return;
      if (request === selectionRequest.current) {
        if (ticket && !drafts.adoptCreatedThread(ticket, created)) return;
        if (ticket) {
          const destination = `${created.workspaceId}:${granted.grantedAt}:${created.id}`;
          browserDrafts.move("welcome", destination, unboundReviewDraftScope(granted));
          if (draftScope === "welcome") imageDraft.moveToScope(destination);
        }
        setNewDraftRequested(false);
        setSelectedThread(created);
        await refreshThreads(created.id);
      } else {
        await refreshThreads();
      }
    } catch {
      if (
        scope === threadScope.current &&
        request === selectionRequest.current
      ) {
        setThreadError("The local thread could not be created.");
      }
    } finally {
      creatingThread.current = false;
      setPendingThreadSelections((count) => count - 1);
    }
  }

  async function requestProjectAccess(intent: DesktopProjectIntent): Promise<void> {
    if (!active || !sdkReady || workspaceCommand.current || workspacePickerActive.current) return;
    setRetainedSelectionRetry(null);
    projects.capture(intent);
    selectionRequest.current += 1;
    drafts.cancelHandoff();
    setSelectedThread(null);
    setThreadError(null);
    emptyDraftRequest.current = null;
    const project = projects.navigation?.projects.find((item) => item.workspaceId === intent.workspaceId);
    if (project?.association !== "known") {
      setThreadError("This saved project's folder association is unavailable. Explicit project recovery is required before its tasks can be opened.");
      return;
    }
    await changeWorkspace({ kind: "retained", workspaceId: intent.workspaceId });
  }

  function startNewTask(workspaceSelectionId?: string): void {
    closeCompactSidebar();
    if (workspaceCommand.current || workspacePickerActive.current || creatingThread.current) return;
    if (workspaceSelectionId && (workspace?.workspaceId !== workspaceSelectionId || workspace.readiness !== "ready")) {
      const project = projects.navigation?.projects.find((item) => item.workspaceId === workspaceSelectionId);
      if (!project) {
        setThreadError("The selected project could not be loaded.");
        return;
      }
      void requestProjectAccess({ workspaceId: project.workspaceId, action: { kind: "create" } });
      return;
    }
    projects.clear();
    setThreadError(null);
    emptyDraftRequest.current = null;
    if (workspace?.readiness === "ready" && sdkReady) {
      void createThread(undefined, !selectedThread);
      return;
    }
    selectionRequest.current += 1;
    drafts.cancelHandoff();
    setSelectedThread(null);
    setNewDraftRequested(true);
  }

  async function openThread(threadId: string, granted = workspace): Promise<void> {
    if (workspaceCommand.current || workspacePickerActive.current) return;
    const knownThread = sidebarThreads.find((thread) => thread.id === threadId);
    if (!knownThread) return;
    if (granted?.readiness !== "ready" || knownThread.workspaceId !== granted.workspaceId) {
      await requestProjectAccess({ workspaceId: knownThread.workspaceId, action: { kind: "open", threadId: knownThread.id } });
      return;
    }
    const scope = threadScope.current;
    drafts.cancelHandoff();
    setNewDraftRequested(false);
    setPendingThreadSelections((count) => count + 1);
    const request = ++selectionRequest.current;
    setThreadError(null);
    try {
      if (!appServerClient || !sdkReady) return;
      const opened = await appServerClient.getThread(knownThread.id);
      if (scope !== threadScope.current || request !== selectionRequest.current) return;
      if (opened.id !== knownThread.id || opened.workspaceId !== granted.workspaceId) {
        setThreadError("The task does not belong to the granted project.");
        return;
      }
      setSelectedThread(opened);
    } catch {
      if (scope === threadScope.current && request === selectionRequest.current) {
        setThreadError("The local thread could not be opened.");
      }
    } finally {
      setPendingThreadSelections((count) => count - 1);
    }
  }

  function threadMutationUnavailableReason(threadId: string): string | undefined {
    const thread = sidebarThreads.find((item) => item.id === threadId);
    if (!thread) return "The local task is unavailable.";
    if (!sdkReady || workspaceBusy || workspaceCommand.current || workspacePickerActive.current) {
      return "Task actions are unavailable while project access is changing.";
    }
    if (workspace?.readiness !== "ready" || thread.workspaceId !== workspace.workspaceId) {
      const project = projects.navigation?.projects.find((item) => item.workspaceId === thread.workspaceId);
      return project?.association === "unlinked"
        ? "Recover this saved project's folder association before changing its tasks."
        : "Open this task and restore its project's access before changing it.";
    }
    if (!threads.some((item) => item.id === threadId)) {
      return "Load this project's tasks before changing them.";
    }
    return undefined;
  }

  async function renameThread(threadId: string, title: string): Promise<void> {
    const unavailableReason = threadMutationUnavailableReason(threadId);
    if (unavailableReason) {
      setThreadError(unavailableReason);
      throw new Error(unavailableReason);
    }
    const known = threads.find((thread) => thread.id === threadId);
    if (!known || !appServerClient)
      throw new Error("The local thread is unavailable.");
    const scope = threadScope.current;
    const request = selectionRequest.current;
    try {
      const renamed = await appServerClient.renameThread(known.id, title);
      if (scope !== threadScope.current) return;
      if (request === selectionRequest.current) {
        setSelectedThread((current) =>
          current?.id === renamed.id ? renamed : current,
        );
      }
      // A newer selection suppresses selection writes, not same-scope metadata refresh.
      await refreshThreads();
    } catch {
      if (scope !== threadScope.current || request !== selectionRequest.current)
        return;
      throw new Error("The local task could not be renamed. Check project access and try again.");
    }
  }

  async function archiveThread(threadId: string): Promise<void> {
    const unavailableReason = threadMutationUnavailableReason(threadId);
    if (unavailableReason) {
      setThreadError(unavailableReason);
      return;
    }
    const thread = threads.find((item) => item.id === threadId);
    if (!thread) return;
    const scope = threadScope.current;
    const request = selectionRequest.current;
    try {
      if (!appServerClient) return;
      const updated = await appServerClient.archiveThread(thread.id);
      if (scope !== threadScope.current) return;
      if (
        request === selectionRequest.current &&
        selectedThread?.id === updated.id
      ) {
        setSelectedThread((current) =>
          current?.id === updated.id ? updated : current,
        );
      }
      await refreshThreads();
    } catch {
      if (scope !== threadScope.current || request !== selectionRequest.current)
        return;
      setThreadError("The local thread could not be updated.");
    }
  }

  async function unarchiveThread(threadId: string): Promise<void> {
    const unavailableReason = threadMutationUnavailableReason(threadId);
    if (unavailableReason) {
      setThreadError(unavailableReason);
      return;
    }
    const thread = threads.find((item) => item.id === threadId);
    if (!thread) throw new Error("The archived task is no longer available.");
    const scope = threadScope.current;
    const request = selectionRequest.current;
    try {
      if (!appServerClient) throw new Error("The local environment is unavailable.");
      const updated = await appServerClient.unarchiveThread(thread.id);
      if (scope !== threadScope.current) throw new Error("The workspace scope changed.");
      if (
        request === selectionRequest.current &&
        selectedThread?.id === updated.id
      ) {
        setSelectedThread((current) =>
          current?.id === updated.id ? updated : current,
        );
      }
      await refreshThreads();
    } catch {
      if (scope === threadScope.current && request === selectionRequest.current)
        setThreadError("The local thread could not be updated.");
      throw new Error("The local thread could not be unarchived.");
    }
  }

  async function setThreadPinned(
    threadId: string,
    pinned: boolean,
  ): Promise<void> {
    const unavailableReason = threadMutationUnavailableReason(threadId);
    if (unavailableReason) {
      setThreadError(unavailableReason);
      return;
    }
    const thread = threads.find((item) => item.id === threadId);
    if (!thread || !appServerClient) return;
    const scope = threadScope.current;
    const request = selectionRequest.current;
    try {
      const updated = pinned
        ? await appServerClient.pinThread(thread.id)
        : await appServerClient.unpinThread(thread.id);
      if (scope !== threadScope.current) return;
      if (request === selectionRequest.current) {
        setSelectedThread((current) =>
          current?.id === updated.id ? updated : current,
        );
      }
      await refreshThreads();
    } catch {
      if (scope !== threadScope.current || request !== selectionRequest.current)
        return;
      setThreadError("The local thread could not be updated.");
    }
  }

  async function setThreadActivityReview(threadId: string, terminalTurnId: string, settled: boolean): Promise<void> {
    const unavailableReason = threadMutationUnavailableReason(threadId);
    if (unavailableReason) throw new Error(unavailableReason);
    const thread = threads.find((item) => item.id === threadId);
    if (!thread || !appServerClient) throw new Error("Load this project's tasks before changing them.");
    const scope = threadScope.current;
    const updated = await appServerClient.setThreadActivityReview({
      threadId: thread.id, terminalTurnId, settled,
    });
    if (scope !== threadScope.current) return;
    setThreads((current) => current.map((item) => item.id === updated.id
      ? { ...item, activityReview: updated.activityReview }
      : item));
    setSelectedThread((current) => current?.id === updated.id
      ? { ...current, activityReview: updated.activityReview }
      : current);
    await refreshThreads();
  }

  const chooseWorkspace = useDesktopWorkspacePicker({
    enabled: active && sdkReady,
    commandActive: workspaceCommand,
    pickerActive: workspacePickerActive,
    onOpenChange: setWorkspacePickerOpen,
    onStart: (preserveProjectIntent) => {
      setRetainedSelectionRetry(null);
      if (!preserveProjectIntent) projects.clear();
      setWorkspaceError(null);
    },
    onPicked: grantWorkspace,
    onCancel: () => {
      if (projects.currentIntent.current) {
        setThreadError("Project access was not changed. Choose the selected project's folder to continue, or select another task.");
      }
    },
    onError: () => setWorkspaceError("The folder could not be added. Choose it again to retry."),
  });

  async function grantWorkspace(selection: WorkspaceSelection): Promise<void> {
    await changeWorkspace({ kind: "folder", selection });
  }

  async function changeWorkspace(source: DesktopWorkspaceAccessSource, promptForMissingGrant = true): Promise<void> {
    if (!active || !sdkReady || !appServerClient || workspaceCommand.current) return;
    const client = appServerClient;
    const retainedSource = source.kind === "retained" ? Object.freeze({ ...source }) : null;
    setRetainedSelectionRetry(null);
    workspaceCommand.current = true;
    setWorkspaceBusy(true);
    setWorkspaceError(null);
    const intent = projects.currentIntent.current;
    threadScope.current += 1;
    selectionRequest.current += 1;
    threadListRequest.current += 1;
    const commandScope = threadScope.current;
    const commandSelection = selectionRequest.current;
    const isCurrent = (): boolean => threadScope.current === commandScope &&
      workspaceAccessContext.current.client === client && workspaceAccessContext.current.enabled &&
      projects.currentIntent.current === intent;
    // Fence old command deliveries, but retain the mounted conversation/draft
    // until the actual grant succeeds. A failed receipt must not erase it.
    let result: Awaited<ReturnType<typeof acquireDesktopWorkspaceAccess>>;
    try {
      result = await acquireDesktopWorkspaceAccess(client, retainedSource ?? source, isCurrent);
    } catch (error: unknown) {
      if (!isCurrent()) return;
      if (retainedSource && intent && retainedSource.workspaceId === intent.workspaceId) {
        setThreadError(null);
        setRetainedSelectionRetry({ client, scope: commandScope, selection: commandSelection, intent, source: retainedSource });
        return;
      }
      setThreadError("Workspace access could not be confirmed. Choose a folder again before opening or creating a task.");
      setWorkspaceError(
        error instanceof AppServerClientError && error.code === "server_error" &&
        (error.method === "workspace/grant" || error.method === "workspace/selectGrant") && error.serverError
          ? error.message
          : "Workspace access could not be confirmed.",
      );
      return;
    } finally {
      workspaceCommand.current = false;
      setWorkspaceBusy(false);
    }

    if (!isCurrent() || result.status === "superseded") return;
    if (result.status === "grant-required") {
      if (promptForMissingGrant) await chooseWorkspace(true);
      else setThreadError("This worktree no longer has saved access. Use Choose folder to restore it.");
      return;
    }
    const granted = result.grant;
    threadScope.current += 1;
    selectionRequest.current += 1;
    threadListRequest.current += 1;
    setSelectedThread(null);
    setThreadError(null);
    setThreads([]);
    setWorkspace(granted);
    closeCompactSidebar();
    void projects.refresh();
    if (intent && projects.currentIntent.current === intent) {
      if (granted.workspaceId !== intent.workspaceId || granted.readiness !== "ready") {
        setThreadError("The chosen folder does not restore the selected project. Choose that project's folder before opening or creating its tasks.");
        return;
      }
      if (intent.action.kind === "open") await openThread(intent.action.threadId, granted);
      else await createThread(undefined, true, granted);
      projects.clear(intent);
    }
    if (granted.readiness === "ready") await refreshThreads();
  }

  const currentRetainedRetry = retainedSelectionRetry && active && sdkReady &&
    retainedSelectionRetry.client === appServerClient &&
    retainedSelectionRetry.scope === threadScope.current &&
    retainedSelectionRetry.selection === selectionRequest.current &&
    retainedSelectionRetry.intent === projects.currentIntent.current ? retainedSelectionRetry : null;
  const retryRetainedSelection = currentRetainedRetry ? () => {
    const captured = currentRetainedRetry;
    if (!active || !sdkReady || workspaceCommand.current || workspacePickerActive.current ||
        threadScope.current !== captured.scope || selectionRequest.current !== captured.selection ||
        projects.currentIntent.current !== captured.intent ||
        workspaceAccessContext.current.client !== captured.client || !workspaceAccessContext.current.enabled) return;
    void changeWorkspace(captured.source);
  } : undefined;

  async function removeProject(workspaceSelectionId: string): Promise<void> {
    if (!appServerClient || !sdkReady || workspaceCommand.current || workspacePickerActive.current) return;
    const project = projects.navigation?.projects.find((item) => item.workspaceId === workspaceSelectionId);
    if (!project) {
      setThreadError("The selected project could not be loaded.");
      return;
    }
    workspaceCommand.current = true;
    setWorkspaceBusy(true);
    const wasCurrent = workspace?.workspaceId === project.workspaceId;
    if (wasCurrent) {
      threadScope.current += 1;
      selectionRequest.current += 1;
      threadListRequest.current += 1;
      setSelectedThread(null);
    }
    const commandScope = threadScope.current;
    let forgotten = false;
    try {
      await appServerClient.forgetLocalWorkspaceProject(project.workspaceId);
      forgotten = true;
      await projects.refresh();
      const current = await appServerClient.getWorkspaceGrant();
      if (commandScope !== threadScope.current) return;
      const scopeChanged = wasCurrent || current?.workspaceId !== workspace?.workspaceId ||
        current?.grantedAt !== workspace?.grantedAt || current?.readiness !== workspace?.readiness;
      if (scopeChanged) {
        threadScope.current += 1;
        selectionRequest.current += 1;
        threadListRequest.current += 1;
        setWorkspace(current);
        setSelectedThread(null);
        setThreads([]);
        setThreadLoadState("ready");
        setThreadError("The project was removed from the sidebar. Select a task or choose a project to continue.");
      }
      if (projects.currentIntent.current?.workspaceId === project.workspaceId) {
        projects.clear();
        setThreadError("The project was removed from the sidebar. Select a task or choose a project to continue.");
      }
      if (scopeChanged && current?.readiness === "ready") await refreshThreads();
    } catch {
      if (commandScope !== threadScope.current) return;
      if (forgotten) setSelectedThread(null);
      setThreadError(forgotten
        ? "The project was removed, but current workspace access could not be loaded. Choose a folder again to continue."
        : "The project could not be removed from the sidebar.");
    } finally {
      workspaceCommand.current = false;
      setWorkspaceBusy(false);
    }
  }

  useEffect(() => {
    if (!active || !sdkReady || workspaceBusy || workspacePickerOpen || nativeOpenRequestId <= lastNativeOpenRequest.current) return;
    lastNativeOpenRequest.current = nativeOpenRequestId;
    void chooseWorkspace();
  }, [active, sdkReady, workspaceBusy, workspacePickerOpen, nativeOpenRequestId, chooseWorkspace]);

  const commandExecution =
    sdkReady && initialization?.client === appServerClient &&
    environment?.kind === "local" && environment.status === "ready" &&
    workspaceBootstrapState.status === "ready" && workspace?.readiness === "ready" &&
    workspaceAvailability.execution.available &&
    !projects.intent && !workspaceBusy && !workspacePickerOpen && !workspaceError
      ? turnConfigurationOptions?.commandExecution
      : undefined;

  const renderedThreadScope = threadScope.current;
  const canBrowseWorktrees = active && sdkReady && !projects.intent && !workspaceBusy &&
    !workspacePickerOpen && pendingThreadSelections === 0 &&
    initialization?.client === appServerClient && workspaceAvailability.worktrees;
  useEffect(() => {
    if (!canBrowseWorktrees) setWorktreePickerScope(null);
  }, [canBrowseWorktrees]);
  const canShowUnboundSummary = active && !selectedThread &&
    Boolean(commandExecution?.plan || commandExecution?.build);
  const summaryRead = useMemo(() => canShowUnboundSummary && appServerClient && workspace
    ? { client: appServerClient, workspace, scope: renderedThreadScope, commandExecution }
    : null, [canShowUnboundSummary, appServerClient, workspace, renderedThreadScope, commandExecution]);
  const [confirmedSummary, setConfirmedSummary] = useState<typeof summaryRead>(null);
  const currentProjectIntent = projects.currentIntent;
  useEffect(() => {
    if (!summaryRead) return;
    let cancelled = false;
    const isCurrent = () => !cancelled && threadScope.current === summaryRead.scope &&
      !workspaceCommand.current && !workspacePickerActive.current && !currentProjectIntent.current;
    if (!isCurrent()) return;
    void summaryRead.client.getWorkspaceGrant().then((grant) => {
      if (isCurrent() && grant?.readiness === "ready" && grant.capabilities.includes("git") &&
          grant.workspaceId === summaryRead.workspace.workspaceId &&
          grant.grantedAt === summaryRead.workspace.grantedAt &&
          grant.repositoryIdentity === summaryRead.workspace.repositoryIdentity) {
        setConfirmedSummary(summaryRead);
      }
    }).catch(() => { /* Keep the Summary hidden without a confirmed current grant. */ });
    return () => { cancelled = true; };
  }, [summaryRead, currentProjectIntent]);

  if (!build || !environment) {
    return <ClientShellLoading label="Loading Desktop" />;
  }

  const localMachine = {
    name: build.machineName,
    platformLabel: build.platform === "darwin" ? "This Mac" : "This computer",
  };
  const projectChangeUnavailableReason = !sdkReady || environment.status !== "ready"
    ? "Reconnect Desktop before changing projects."
    : workspaceBusy || workspacePickerOpen || pendingThreadSelections > 0 ||
      workspaceBootstrapState.status === "connecting" || workspaceBootstrapState.status === "loading"
      ? "Wait for project access to finish before changing projects."
      : undefined;

  const openComposerProjectPicker = () => {
    if (!active || projectChangeUnavailableReason || workspaceCommand.current || workspacePickerActive.current) return;
    if (canBrowseWorktrees && !projects.currentIntent.current && readDevicePreferences().projectPicker === "worktrees") {
      setWorktreePickerScope(threadScope.current);
    } else {
      void chooseWorkspace(Boolean(projects.currentIntent.current));
    }
  };

  const environmentSummary = (onOpenChanges: () => void) => {
    if (!active) return null;
    if (!selectedThread) {
      return summaryRead && confirmedSummary === summaryRead ? (
        <EnvironmentSummaryMenu
          repo={null}
          branch=""
          commandExecution={summaryRead.commandExecution}
          pullRequestResult={null}
        />
      ) : null;
    }
    if (selectedThread.workspaceId !== workspace?.workspaceId ||
        workspace.readiness !== "ready" || projects.intent || workspaceBusy || workspacePickerOpen || workspaceError) return null;
    return (
      <EnvironmentSummaryMenu
        commandExecution={commandExecution}
        repo={{ default_branch: workspace.branch ?? "" }}
        branch={workspace.branch ?? ""}
        readOnlyBranch={Boolean(workspace.branch)}
        changedFileCount={savedScopeActive && savedReview.read.status === "ready" ? savedReview.read.diff?.files.length : undefined}
        onOpenChanges={(workspace.capabilities.includes("git") && savedReview.selection) || workspaceAvailability.gitReads ? onOpenChanges : undefined}
        onOpenCommit={
          savedScopeActive &&
          sdkReady && environment.status === "ready" &&
          workspaceAvailability.commit &&
          savedReview.read.status === "ready" && savedReview.read.diff?.files.length
            ? () => setCommitOpen(true)
            : undefined
        }
        pullRequestResult={{ status: "unavailable", sessionId: selectedThread.id }}
      />
    );
  };

  function closeCompactSidebar(): void {
    if (window.matchMedia("(max-width: 1023px)").matches) setSidebarOpen(false);
  }

  return (
    <>
      <ClientShell
        environment={environment.status === "ready" ? undefined : environment}
        onEnvironmentRetry={() => void window.desktop.restartEnvironment()}
      >
        <WorkspaceFrame
          className="desktop-workspace-frame"
          sidebarOpen={active && sidebarOpen}
          onSidebarOpenChange={setSidebarOpen}
          sidebar={
            <DesktopSidebar
              width={320}
              workspace={workspace}
              projects={projects.navigation?.projects ?? []}
              threads={sidebarThreads}
              selectedThreadId={selectedThread?.id ?? null}
              loadState={workspaceBootstrapState.status === "error" ? "error" : projects.status}
              threadError={threadError ?? (projects.status === "error" ? "The local project list could not be loaded." : null) ?? (!workspacePickerOpen ? workspaceError ?? (workspaceBootstrapState.status === "error" ? workspaceBootstrapState.message : null) : null)}
              canManageWorkspace={(id) => sdkReady && !workspaceBusy && Boolean(projects.navigation?.projects.some((project) => project.workspaceId === id))}
              onRemoveWorkspace={removeProject}
              onOpenSettings={() => {
                closeCompactSidebar();
                setSettingsTarget("general");
              }}
              visible={active && sidebarOpen}
              onSelect={(threadId) => {
                closeCompactSidebar();
                if (workspaceCommand.current || workspacePickerActive.current) return;
                projects.clear();
                void openThread(threadId);
              }}
              onCreate={startNewTask}
              onAddWorkspace={
                sdkReady ? () => void chooseWorkspace() : undefined
              }
              onRenameSession={renameThread}
              threadMutationUnavailableReason={threadMutationUnavailableReason}
              onPin={(threadId) => setThreadPinned(threadId, true)}
              onUnpin={(threadId) => setThreadPinned(threadId, false)}
              onArchive={archiveThread}
              onActivityReview={setThreadActivityReview}
              onUnarchive={(id) => unarchiveThread(id).catch(() => {})}
              onClose={() => setSidebarOpen(false)}
            />
          }
          topBar={
            <WorkspaceTopBar
              title={selectedThread?.title}
              actions={<>
                {environmentSummary(() => {
                  setRightPanelOpen(true);
                  setChangesRequestId((id) => id + 1);
                })}
                {!rightPanelOpen ? (
                  <WorkspaceReviewControls
                    onToggleRightSidebar={() => setRightPanelOpen((open) => !open)}
                    toggleButtonRef={rightPanelToggleRef}
                  />
                ) : null}
              </>}
            />
          }
          rightPanel={
            active ? (
              <DesktopRightPanel
                agentLauncher={agentLauncher}
                browserDraft={browserDrafts.draft}
                browserImageDraft={imageDraft}
                visible={rightPanelOpen}
                onShow={() => setRightPanelOpen(true)}
                changesRequestId={changesRequestId}
                onResize={(width) => setRightPanelWidth(clampRightSidebarWidth(width))}
                workspace={workspace}
                threadId={selectedThread?.id ?? null}
                review={
                  appServerClient && sdkReady && environment.status === "ready" &&
                  environment.kind === "local" && workspace?.readiness === "ready" && workspace.capabilities.includes("git")
                    ? {
                        scope: {
                          workspaceId: workspace.workspaceId,
                          grantedAt: workspace.grantedAt,
                          readiness: workspace.readiness,
                          threadId: selectedThread?.id ?? null,
                        },
                        selection: savedReview.selection,
                        content: (controls) => (
                          <DesktopWorkspaceReview
                            client={appServerClient}
                            workspaceId={workspace.workspaceId}
                            liveAvailable={workspaceAvailability.gitReads}
                            controls={controls}
                            scopeControls={{
                              value: activeReviewSource,
                              onChange: (value) => {
                                setReviewSource({ key: reviewSourceKey, value });
                                setCommitOpen(false);
                              },
                              availableScopes: availableReviewScopes,
                            }}
                            saved={{
                              read: savedReview.read,
                              onRetry: savedReview.retry,
                              selection: savedReview.selection,
                              scope: reviewScope ? {
                                workspaceId: reviewScope.workspaceId,
                                threadId: reviewScope.threadId,
                                grantGrantedAt: reviewScope.grantedAt,
                              } : null,
                              availability: workspaceAvailability.review
                                ? { available: true }
                                : {
                                    available: false,
                                    reason:
                                      "This environment does not provide saved turn review.",
                                  },
                            }}
                          />
                        ),
                      }
                    : null
                }
                files={
                  appServerClient &&
                  sdkReady &&
                  environment.status === "ready" &&
                  environment.kind === "local" &&
                  workspace?.readiness === "ready"
                    ? {
                        workspaceId: workspace.workspaceId,
                        grantedAt: workspace.grantedAt,
                        readiness: workspace.readiness,
                        content: (controls) => (
                          <DesktopWorkspaceFilesMount
                            controls={controls}
                            client={appServerClient}
                            workspaceId={workspace.workspaceId}
                            workspaceName={workspace.displayName}
                            grantedAt={workspace.grantedAt}
                            readiness={workspace.readiness}
                            availability={
                              workspaceAvailability.files
                                ? { available: true }
                                : {
                                    available: false,
                                    reason:
                                      environment.unavailableCapabilities.find(
                                        (item) =>
                                          item.capability ===
                                          "workspace-files-v1",
                                      )?.reason ??
                                      "This local environment does not provide workspace file reads.",
                                  }
                            }
                          />
                        ),
                      }
                    : undefined
                }
                filesUnavailableReason="Local workspace file reads are unavailable in this environment."
                onClose={() => {
                  restoreRightPanelFocus.current = true;
                  setRightPanelOpen(false);
                }}
              />
            ) : undefined
          }
          rightPanelVisible={rightPanelOpen}
          rightPanelWidth={rightPanelWidth}
          rightPanelLabel="Right sidebar"
        >
          <WorkspaceSummaryLayout>
          {workspace?.readiness === "ready" &&
          selectedThread &&
          appServerClient &&
          sdkReady ? (
            <DesktopConversation
              active={active}
              onPlacementChange={onPlacementChange}
              key={`${workspace.workspaceId}:${workspace.grantedAt}:${workspace.readiness}`}
              client={appServerClient}
              thread={selectedThread}
              environmentId={initialization?.environmentId ?? null}
              draftHandoff={drafts.handoffFor(selectedThread)}
              browserDraft={browserDrafts.draft}
              imageDraft={imageDraft}
              providerReady={sdkReady}
              workspaceGrantAt={workspace.grantedAt}
              fileAvailability={workspaceAvailability.files ? { available: true } : { available: false, reason: "Workspace file suggestions are unavailable in this environment." }}
              projectName={workspace.displayName}
              localMachine={localMachine}
              projectChangeUnavailableReason={projectChangeUnavailableReason}
              onProjectClick={openComposerProjectPicker}
              execution={workspaceAvailability.execution}
              threadInputsAvailable={workspaceAvailability.threadInputs}
              onThreadsChanged={() => {
                if (renderedThreadScope === threadScope.current) void refreshThreads();
              }}
              onConnectProvider={() => setSettingsTarget("connect")}
              onManageAgents={() => setSettingsTarget("agents")}
              onOpenToolSettings={setSettingsTarget}
              onManageModels={() => setSettingsTarget("models")}
              harnesses={pickerHarnesses}
              providerRevision={providerRevision}
              configurationOptions={turnConfigurationOptions}
              onAdmissionConfirmed={(admission) => {
                if (renderedThreadScope !== threadScope.current ||
                    admission.run.workspaceId !== workspace.workspaceId ||
                    admission.turn.threadId !== selectedThread.id) return;
                void refreshThreads();
              }}
              onLatestReviewTurn={rememberLatestReview}
              onReviewTurn={workspace.capabilities.includes("git") ? (turn) => {
                if (renderedThreadScope !== threadScope.current ||
                    turn.workspaceId !== workspace.workspaceId ||
                    turn.threadId !== selectedThread.id) return;
                savedReview.select(turn);
                setReviewSource({ key: reviewSourceKey, value: "turn-diff" });
                setChangesRequestId((id) => id + 1);
                setRightPanelOpen(true);
              } : undefined}
            />
          ) : (
            <DesktopWorkspaceBootstrapHero
              showProjectChip={false}
              workspace={workspace}
              state={workspaceBootstrapState}
              threadLoadState={threadLoadState}
              threadError={threadError}
              onRetryThreads={() => { if (sdkReady) void refreshThreads(); }}
              onChoose={openComposerProjectPicker}
              onRetry={retryWorkspaceRead}
              onRetryRetainedSelection={retryRetainedSelection}
              canRetry={environment.status === "ready" && !workspaceBusy && !workspacePickerOpen}
            >
              <DesktopComposer
                workspaceBar={
                  <DesktopComposerWorkspaceBar
                    localMachine={localMachine}
                    active={active}
                    onPlacementChange={onPlacementChange}
                    scopeKey={`unbound:${workspace?.workspaceId ?? "none"}:${workspace?.grantedAt ?? "none"}:${projects.intent?.workspaceId ?? "none"}`}
                    projectName={!projects.intent ? workspace?.displayName : undefined}
                    onChooseProject={openComposerProjectPicker}
                    disabledReason={projectChangeUnavailableReason}
                  />
                }
                client={appServerClient}
                isHidden={!active}
                viewActive={active}
                workspaceId={!projects.intent && workspace?.readiness === "ready" ? workspace.workspaceId : null}
                grantedAt={!projects.intent && workspace?.readiness === "ready" ? workspace.grantedAt : null}
                threadId={null}
                providerReady={sdkReady}
                unboundDraft={drafts.unbound}
                imageDraft={imageDraft}
                browserDraft={browserDrafts.draft}
                fileAvailability={{ available: false, reason: "Restore project access to browse files." }}
                busy={false}
                layout="hero"
                submissionUnavailableReason={workspace?.readiness === "ready"
                  ? workspaceAvailability.execution.available
                    ? "Open or create a task to send your message."
                    : workspaceAvailability.execution.reason
                  : "Choose or restore a project to send your message."}
                onConnectProvider={() => setSettingsTarget("connect")}
                onManageAgents={() => setSettingsTarget("agents")}
                onOpenToolSettings={setSettingsTarget}
                onManageModels={() => setSettingsTarget("models")}
                harnesses={pickerHarnesses}
                providerRevision={providerRevision}
                configurationOptions={turnConfigurationOptions}
                initialConfiguration={null}
                pendingConfiguration={null}
                pendingSelection={null}
              />
            </DesktopWorkspaceBootstrapHero>
          )}
          </WorkspaceSummaryLayout>
        </WorkspaceFrame>
      </ClientShell>
      {canBrowseWorktrees && worktreePickerScope === renderedThreadScope && workspace && appServerClient ? (
        <DesktopLinkedWorktreePicker
          key={`${workspace.workspaceId}:${workspace.grantedAt}`}
          client={appServerClient}
          workspace={workspace}
          onClose={() => setWorktreePickerScope(null)}
          onChooseFolder={() => {
            setWorktreePickerScope(null);
            if (worktreePickerScope === threadScope.current) void chooseWorkspace();
          }}
          onSelect={(workspaceId) => {
            setWorktreePickerScope(null);
            if (worktreePickerScope === threadScope.current)
              void changeWorkspace({ kind: "retained", workspaceId }, false);
          }}
        />
      ) : null}
      {appServerClient ? (
        <DesktopSavedCommitDialog
          isOpen={active && commitOpen && savedScopeActive}
          onClose={() => setCommitOpen(false)}
          client={appServerClient}
          selection={savedReview.selection}
          diff={savedReview.read.status === "ready" ? savedReview.read.diff : null}
          scope={reviewScope}
          publication={localPublicationAvailable ? localPublication : undefined}
          availability={
            sdkReady && environment.status === "ready" &&
            workspaceAvailability.commit
              ? { available: true }
              : { available: false, reason: "Committing saved changes is unavailable in this Desktop runtime." }
          }
        />
      ) : null}
      {settingsTarget !== undefined && <Suspense fallback={null}>
        <DesktopSettingsDialog
          localAgents={active && sdkReady && workspace?.readiness === "ready" ? {
            project: workspace.displayName,
            open: launchAgent,
          } : undefined}
          open={active && settingsTarget !== null}
          hostedAccount={hostedAccount}
          onBrowseWorktrees={canBrowseWorktrees && workspace && !projectChangeUnavailableReason && !projects.currentIntent.current
            ? () => {
              if (!workspaceCommand.current && !workspacePickerActive.current && !projects.currentIntent.current &&
                threadScope.current === renderedThreadScope) setWorktreePickerScope(renderedThreadScope);
            } : undefined}
          onOpenCloud={onPlacementChange ? () => {
            setSettingsTarget(null);
            setProviderRevision(value => value + 1);
            onPlacementChange("cloud");
          } : undefined}
          initialSection={settingsTarget ?? "general"}
          onChooseWorkspace={sdkReady ? () => void chooseWorkspace() : undefined}
          onUnarchiveThread={unarchiveThread}
          onClose={() => {
            setSettingsTarget(null);
            setProviderRevision((value) => value + 1);
          }}
          client={appServerClient}
          ready={sdkReady}
          skillsWorkspace={workspace?.readiness === "ready" ? workspace : null}
          harnessScope={harnessScope}
          build={build}
        />
      </Suspense>}
    </>
  );
}
