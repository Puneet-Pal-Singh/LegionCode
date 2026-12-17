import {
  ClientShell,
  ClientShellLoading,
  getInitialRightSidebarWidth,
  clampRightSidebarWidth,
  EnvironmentSummaryMenu,
  WorkspaceReviewControls,
  WorkspaceFrame,
  WorkspaceSummaryLayout,
  WorkspaceTopBar,
} from "@legioncode/client-ui";
import { AppServerClientError, createAppServerClient, type AppServerClient } from "@legioncode/sdk";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppServerEnvironmentSnapshot } from "@repo/platform-protocol";
import type { Thread } from "@repo/platform-protocol";

import type {
  DesktopBuildInfo,
  WorkspaceSelection,
} from "../../shared/desktop-api";
import { DesktopLocalPublicationReplySchema, type DesktopLocalPublicationScope } from "../../shared/local-publication";
import { DesktopSidebar } from "./DesktopSidebar";
import { useDesktopWorkspacePicker } from "./useDesktopWorkspacePicker";
import { acquireDesktopWorkspaceAccess, type DesktopWorkspaceAccessSource } from "./desktop-workspace-access";
import { desktopWorkspaceAvailability } from "./desktop-workspace-availability";
import { DesktopSettingsDialog } from "./DesktopSettingsDialog";
import type { DesktopHostedAccountControls } from "./useDesktopHostedAccount";
import { DesktopRightPanel, type DesktopFileOpenRequest } from "./DesktopRightPanel";
import { DesktopWorkspaceFilesMount } from "./DesktopWorkspaceFilesMount";
import { DesktopConversation } from "./DesktopConversation";
import { DesktopComposer } from "./DesktopComposer";
import { DesktopComposerWorkspaceBar } from "./DesktopComposerWorkspaceBar";
import { DesktopProjectSources } from "./DesktopProjectSources";
import { DesktopProjectPicker, type DesktopProjectChip } from "./DesktopProjectPicker";
import { DesktopLinkedWorktreePicker } from "./DesktopLinkedWorktreePicker";
import { useDesktopProjectNavigation, type DesktopProjectIntent } from "./useDesktopProjectNavigation";
import { useDesktopComposerDraft, type DesktopComposerDraftValue } from "./useDesktopComposerDraft";
import { useDesktopPendingTitleProjectionRefresh } from "./useDesktopPendingTitleProjectionRefresh";
import { DesktopWorkspaceReview } from "./DesktopWorkspaceReview";
import type { DesktopReviewSource } from "./DesktopReviewPresentation";
import { DesktopSavedCommitDialog, type DesktopSavedPublication } from "./DesktopSavedCommitDialog";
import { useDesktopSavedReviewSelection } from "./useDesktopSavedReviewSelection";
import { DesktopWorkspaceBootstrapHero, useDesktopWorkspaceBootstrap } from "./DesktopWorkspaceBootstrap";
import { DesktopErrorNotice, DesktopWorkspaceNotices } from "./DesktopWorkspaceNotices";

type ThreadLoadState = "loading" | "ready" | "error";

function createLocalPublication(scope: DesktopLocalPublicationScope): DesktopSavedPublication {
  return {
    async readRecorded(receipt) {
      const result = DesktopLocalPublicationReplySchema.parse(await window.desktop.request({
        type: "read-reviewed-publication",
        scope,
        turnId: receipt.turnId,
        artifactId: receipt.artifactId,
        commitSha: receipt.commitSha,
      }));
      if (result.status === "no-recorded-publication") return null;
      if (result.status === "available") throw new Error("The saved publication was not recognized");
      return result;
    },
    async publish(receipt, input) {
      const result = DesktopLocalPublicationReplySchema.parse(await window.desktop.request({
        type: "publish-reviewed-commit",
        scope,
        turnId: receipt.turnId,
        artifactId: receipt.artifactId,
        commitSha: receipt.commitSha,
        ...input,
      }));
      if (result.status === "available" || result.status === "no-recorded-publication")
        throw new Error("The publish result was not recognized");
      return result;
    },
    async reconcile(operationId) {
      const result = DesktopLocalPublicationReplySchema.parse(await window.desktop.request({
        type: "reconcile-local-publication", scope, operationId,
      }));
      if (result.status === "available" || result.status === "no-recorded-publication")
        throw new Error("The publication check result was not recognized");
      return result;
    },
  };
}

export function DesktopLocalWorkspace({ active = true, onPlacementChange, hostedAccount, onOpenGitHub, nativeOpenRequestId = 0 }: {
  active?: boolean;
  onPlacementChange?: (placement: "local" | "cloud") => void;
  hostedAccount?: DesktopHostedAccountControls;
  onOpenGitHub: () => void;
  nativeOpenRequestId?: number;
}): React.JSX.Element {
  const lastNativeOpenRequest = useRef(0);
  const selectionRequest = useRef(0);
  const threadScope = useRef(0);
  const threadListRequest = useRef(0);
  const [build, setBuild] = useState<DesktopBuildInfo | null>(null);
  const [environment, setEnvironment] =
    useState<AppServerEnvironmentSnapshot | null>(null);
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [projectSources, setProjectSources] = useState<{ back?: () => void } | null>(null);
  const [worktreePickerScope, setWorktreePickerScope] = useState<number | null>(null);
  const [workspaceError, setWorkspaceError] = useState<string | null>(null);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [threadLoadState, setThreadLoadState] =
    useState<ThreadLoadState>("loading");
  const [selectedThread, setSelectedThread] = useState<Thread | null>(null);
  const [settingsTarget, setSettingsTarget] = useState<"general" | "connect-only" | "manage-models-only" | null>(null);
  const [providerRevision, setProviderRevision] = useState(0);
  const refreshProviderCredentials = useCallback(() => setProviderRevision((value) => value + 1), []);
  const [commitOpen, setCommitOpen] = useState(false);
  const account = hostedAccount?.snapshot;
  const publicationAccountId = account?.state === "signed_in" ? account.account?.id : undefined;
  const publicationTarget = account?.target;
  const publicationGeneration = account?.generation;
  const publicationScope = useMemo(() => publicationTarget && publicationAccountId && publicationGeneration !== undefined
    ? { target: publicationTarget, accountId: publicationAccountId, generation: publicationGeneration } : null,
  [publicationTarget, publicationAccountId, publicationGeneration]);
  const publicationScopeKey = publicationScope === null ? null : JSON.stringify(publicationScope);
  const publication = useMemo(() => publicationScope ? createLocalPublication(publicationScope) : undefined, [publicationScope]);
  const [availablePublicationScope, setAvailablePublicationScope] = useState<string | null>(null);
  const accountBusy = hostedAccount?.busy === true;
  useEffect(() => {
    if (!active || !commitOpen || accountBusy || publicationScope === null) {
      setAvailablePublicationScope(null);
      return;
    }
    let current = true;
    void window.desktop.request({ type: "local-publication-status", scope: publicationScope })
      .then((response) => {
        const status = DesktopLocalPublicationReplySchema.safeParse(response);
        if (current) setAvailablePublicationScope(status.success && status.data.status === "available" ? publicationScopeKey : null);
      }).catch(() => {
        if (current) setAvailablePublicationScope(null);
      });
    return () => { current = false; };
  }, [active, commitOpen, accountBusy, publicationScope, publicationScopeKey]);
  const [reviewSource, setReviewSource] = useState<{ key: string; value: DesktopReviewSource } | null>(null);
  const [rightPanelOpen, setRightPanelOpen] = useState(false);
  const [fileOpenRequest, setFileOpenRequest] = useState<DesktopFileOpenRequest | null>(null);
  const finishFileOpen = useCallback((request: DesktopFileOpenRequest) => {
    setFileOpenRequest((pending) => pending === request ? null : pending);
  }, []);
  const [rightPanelWidth, setRightPanelWidth] = useState(() => getInitialRightSidebarWidth(window.innerWidth));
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
  const [projectDetached, setProjectDetached] = useState(false);
  const drafts = useDesktopComposerDraft();
  const welcomeRef = useRef<HTMLDivElement>(null);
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
    workspace: retainedWorkspace,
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
    onWorkspaceReady: () => { void refreshThreads(); },
    onWorkspaceUnavailable: () => {
      selectionRequest.current += 1;
      threadListRequest.current += 1;
      setThreads([]);
      setSelectedThread(null);
      setThreadLoadState("ready");
    },
    onInitializeError: () => setThreadLoadState("error"),
  });

  const workspace = projectDetached ? null : retainedWorkspace;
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
    enabled: sdkReady,
    revision: workspace?.grantedAt ?? null,
  });
  const sidebarThreads = useMemo(() => {
    const metadata = new Map((projects.navigation?.threads ?? []).map((thread) => [thread.id, thread]));
    for (const thread of threads) metadata.set(thread.id, thread);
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
  const savedReview = useDesktopSavedReviewSelection(
    reviewScope,
    workspaceAvailability.review,
  );
  const reviewSourceKey = JSON.stringify([workspace?.workspaceId, workspace?.grantedAt, selectedThread?.id]);
  const activeReviewSource = reviewSource?.key === reviewSourceKey ? reviewSource.value : "turn-diff";

  useEffect(() => { setSettingsTarget(null); }, [workspace?.workspaceId, workspace?.grantedAt, workspace?.readiness]);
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
    void window.desktop.getBuildInfo().then(setBuild);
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
    if (latest && !drafts.hasUnboundDraft && !newDraftRequested) {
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
    newDraftRequested,
    pendingThreadSelections,
    projects.intent,
    workspacePickerOpen,
    workspaceBusy,
  ]);

  async function refreshThreads(preferredSelectionId?: string): Promise<void> {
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
      void projects.refresh();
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

  function threadMutationUnavailableReason(threadId: string, action: "rename" | "organize"): string | undefined {
    const thread = sidebarThreads.find((item) => item.id === threadId);
    if (!thread) return "The local task is unavailable.";
    if (!sdkReady || workspaceBusy || workspaceCommand.current || workspacePickerActive.current) {
      return "Task actions are unavailable while project access is changing.";
    }
    if (action === "organize") return undefined;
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
    const unavailableReason = threadMutationUnavailableReason(threadId, "rename");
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

  async function updateThreadOrganization(
    threadId: string,
    action: "archiveThread" | "unarchiveThread" | "pinThread" | "unpinThread",
  ): Promise<void> {
    const unavailableReason = threadMutationUnavailableReason(threadId, "organize");
    const thread = sidebarThreads.find((item) => item.id === threadId);
    const client = appServerClient;
    try {
      if (unavailableReason || !thread || !client)
        throw new Error(unavailableReason ?? "The local task is unavailable.");
      const updated = await client[action](thread.id);
      if (workspaceAccessContext.current.client !== client) return;
      setThreads((current) => current.map((item) => item.id === updated.id ? updated : item));
      setSelectedThread((current) => current?.id === updated.id ? updated : current);
      await projects.refresh();
    } catch {
      const message = unavailableReason ?? "The local task could not be updated.";
      if (workspaceAccessContext.current.client === client) setThreadError(message);
      if (action === "unarchiveThread") throw new Error(message);
    }
  }

  function archiveThread(threadId: string) {
    return updateThreadOrganization(threadId, "archiveThread");
  }

  function unarchiveThread(threadId: string) {
    return updateThreadOrganization(threadId, "unarchiveThread");
  }

  function setThreadPinned(threadId: string, pinned: boolean) {
    return updateThreadOrganization(threadId, pinned ? "pinThread" : "unpinThread");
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
      setThreadError(null);
    },
    onPicked: grantWorkspace,
    onCancel: () => {
      if (projects.currentIntent.current) {
        setThreadError("Project access was not changed. Choose the selected project's folder to continue, or select another task.");
      }
    },
    onError: (request) => setWorkspaceError(
      request && request !== "open-folder" && request.mode === "clone-url"
        ? "Git could not clone the repository. Check the URL and choose a new destination."
        : request && request !== "open-folder" ? "The Git project could not be created. Choose a new folder to retry."
        : "The folder could not be added. Choose it again to retry.",
    ),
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
    setProjectDetached(false);
    closeCompactSidebar();
    void projects.refresh();
    // The grant already selected the folder. Resume the old task action only
    // when this selection actually restored that task's project.
    if (intent && granted.workspaceId === intent.workspaceId && granted.readiness === "ready") {
      if (intent.action.kind === "open") await openThread(intent.action.threadId, granted);
      else await createThread(undefined, true, granted);
    }
    if (intent) projects.clear(intent);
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
  if (!build || !environment) {
    return <ClientShellLoading label="Loading Desktop" />;
  }

  const localMachine = {
    name: build.machineName,
    platformLabel: build.platform === "darwin" ? "This Mac" : "This computer",
    ready: environment.status === "ready",
  };

  const projectChangeUnavailableReason = !sdkReady || environment.status !== "ready"
    ? "Reconnect Desktop before changing projects."
    : workspaceBusy || workspacePickerOpen || pendingThreadSelections > 0 ||
      workspaceBootstrapState.status === "connecting" || workspaceBootstrapState.status === "loading"
      ? "Wait for project access to finish before changing projects."
      : undefined;

  const folderAccessNeedsRestore = workspace?.readiness === "missing" || Boolean(projects.intent);
  const openComposerProjectPicker = () => {
    if (!active || projectChangeUnavailableReason || workspaceCommand.current || workspacePickerActive.current) return;
    if (canBrowseWorktrees && !projects.currentIntent.current) {
      setWorktreePickerScope(threadScope.current);
    } else {
      void chooseWorkspace();
    }
  };

  function startWithoutProject(draft?: DesktopComposerDraftValue) {
    if (!active || projectChangeUnavailableReason || workspaceCommand.current || workspacePickerActive.current) return;
    if (draft) drafts.unbound.update(() => draft);
    drafts.cancelHandoff();
    projects.clear();
    setRetainedSelectionRetry(null);
    setWorkspaceError(null);
    threadScope.current += 1;
    selectionRequest.current += 1;
    threadListRequest.current += 1;
    emptyDraftRequest.current = null;
    setThreadError(null);
    setSelectedThread(null);
    setThreads([]);
    setThreadLoadState("ready");
    setNewDraftRequested(true);
    setProjectDetached(true);
    setRightPanelOpen(false);
    requestAnimationFrame(() => welcomeRef.current?.querySelector("textarea")?.focus({ preventScroll: true }));
  }

  const projectName = workspace?.readiness === "ready" && !projects.intent ? workspace.displayName : undefined;
  const canRetryWorkspace = active && environment.status === "ready" && !workspaceBusy && !workspacePickerOpen;
  const workspaceNotice = threadError ?? workspaceError;
  const pendingProjectAccess = projects.intent && projects.navigation?.projects.some(
    (project) => project.workspaceId === projects.intent?.workspaceId && project.association === "known",
  );
  const renderProjectTrigger = (
    reason = projectChangeUnavailableReason,
    chip?: DesktopProjectChip,
  ) => (
    <DesktopProjectPicker
      chip={chip}
      projectName={projectName}
      selectedId={projectName ? workspace?.workspaceId : undefined}
      projects={(projects.navigation?.projects ?? []).flatMap((project) =>
        project.association === "known" ? [{ id: project.workspaceId, label: project.displayName }] : [],
      )}
      unavailableReason={active ? reason : "Local workspace is inactive."}
      onSelect={(id) => {
        if (workspace?.workspaceId !== id || workspace.readiness !== "ready" || projects.currentIntent.current) {
          startNewTask(id);
        }
      }}
      onNoProject={() => startWithoutProject()}
      onWorktrees={canBrowseWorktrees && !projects.intent ? openComposerProjectPicker : undefined}
      onAdd={(back) => setProjectSources({ back })}
      onManage={() => {
        setSidebarOpen(true);
        requestAnimationFrame(() => {
          Array.from(document.querySelectorAll<HTMLButtonElement>('button[aria-label="Add project"]'))
            .find((button) => button.getClientRects().length > 0)?.focus();
        });
      }}
    />
  );

  const environmentSummary = (onOpenChanges: () => void) => {
    if (!active || !sdkReady || workspace?.readiness !== "ready" ||
        (selectedThread && selectedThread.workspaceId !== workspace.workspaceId) ||
        projects.intent || workspaceBusy || workspacePickerOpen || workspaceError) return null;

    const hasTaskActivity = Boolean(
      selectedThread?.activeRunId || selectedThread?.activeLeafItemId || selectedThread?.lastTerminalTurnId,
    );
    if (!hasTaskActivity && !workspace.branch && !workspaceAvailability.gitReads && !commandExecution) return null;
    return (
      <EnvironmentSummaryMenu
        enableKeyboardShortcut
        commandExecution={commandExecution}
        repo={{ default_branch: workspace.branch ?? "" }}
        branch={workspace.branch ?? ""}
        readOnlyBranch={Boolean(workspace.branch)}
        changedFileCount={activeReviewSource === "turn-diff" && savedReview.read.status === "ready" ? savedReview.read.diff?.files.length : undefined}
        onOpenChanges={(workspace.capabilities.includes("git") && savedReview.selection) || workspaceAvailability.gitReads ? onOpenChanges : undefined}
        onOpenCommit={
          activeReviewSource === "turn-diff" &&
          sdkReady && environment.status === "ready" &&
          workspaceAvailability.commit &&
          savedReview.read.status === "ready" && savedReview.read.diff?.files.length
            ? () => setCommitOpen(true)
            : undefined
        }
        pullRequestResult={selectedThread && hasTaskActivity
          ? { status: "unavailable", sessionId: selectedThread.id }
          : null}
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
                projectChangeUnavailableReason ? undefined : () => setProjectSources({})
              }
              onRenameSession={renameThread}
              threadMutationUnavailableReason={threadMutationUnavailableReason}
              onPin={(threadId) => setThreadPinned(threadId, true)}
              onUnpin={(threadId) => setThreadPinned(threadId, false)}
              onArchive={archiveThread}
              onUnarchive={(id) => unarchiveThread(id).catch(() => {})}
              onClose={() => setSidebarOpen(false)}
            />
          }
          topBar={
            <WorkspaceTopBar
              title={selectedThread?.title ?? "New task"}
              context={projectName ?? "No project"}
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
            active && rightPanelOpen ? (
              <DesktopRightPanel
                changesRequestId={changesRequestId}
                fileOpenRequest={fileOpenRequest}
                onFileOpenRequestHandled={finishFileOpen}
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
                              availableScopes: workspaceAvailability.gitReads
                                ? ["turn-diff", "git-changes"] : ["turn-diff"],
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
                  setFileOpenRequest(null);
                  restoreRightPanelFocus.current = true;
                  setRightPanelOpen(false);
                }}
              />
            ) : undefined
          }
          rightPanelWidth={rightPanelWidth}
          rightPanelLabel="Files and saved turn review"
        >
          <WorkspaceSummaryLayout>
          <DesktopWorkspaceNotices>
          {active && !workspacePickerOpen ? (
            workspaceBootstrapState.status === "error" ? (
              <DesktopErrorNotice message={workspaceBootstrapState.message} actionLabel="Retry"
                onOpen={canRetryWorkspace ? retryWorkspaceRead : undefined} />
            ) : retryRetainedSelection ? (
              <DesktopErrorNotice message="Project access could not be confirmed." actionLabel="Retry"
                onOpen={canRetryWorkspace ? retryRetainedSelection : undefined} />
            ) : workspaceNotice ? (
              <DesktopErrorNotice message={workspaceNotice}
                technicalDetails={threadError ? workspaceError ?? undefined : undefined}
                actionLabel={pendingProjectAccess ? "Restore access" : "Choose folder"}
                onOpen={canRetryWorkspace && (pendingProjectAccess || workspaceError)
                  ? () => void chooseWorkspace(Boolean(pendingProjectAccess))
                  : undefined} />
            ) : threadLoadState === "error" && workspace?.readiness === "ready" ? (
              <DesktopErrorNotice message="The local task list could not be loaded." actionLabel="Retry"
                onOpen={canRetryWorkspace && sdkReady ? () => void refreshThreads() : undefined} />
            ) : null
          ) : null}
          {workspace?.readiness === "ready" &&
          selectedThread &&
          appServerClient &&
          sdkReady ? (
            <DesktopConversation
              active={active}
              localMachine={localMachine}
              onPlacementChange={onPlacementChange}
              key={`${workspace.workspaceId}:${workspace.grantedAt}:${workspace.readiness}`}
              client={appServerClient}
              thread={selectedThread}
              draftHandoff={drafts.handoffFor(selectedThread)}
              providerReady={sdkReady}
              workspaceGrantAt={workspace.grantedAt}
              fileAvailability={workspaceAvailability.files ? { available: true } : { available: false, reason: "Workspace file suggestions are unavailable in this environment." }}
              projectName={workspace.displayName}
              projectChangeUnavailableReason={projectChangeUnavailableReason}
              onProjectClick={openComposerProjectPicker}
              renderProjectTrigger={renderProjectTrigger}
              renderProjectPicker={renderProjectTrigger}
              onStartWithoutProject={startWithoutProject}
              execution={workspaceAvailability.execution}
              onConnectProvider={() => setSettingsTarget("connect-only")}
              onManageModels={() => setSettingsTarget("manage-models-only")}
              providerRevision={providerRevision}
              configurationOptions={turnConfigurationOptions}
              onAdmissionConfirmed={(admission) => {
                if (renderedThreadScope !== threadScope.current ||
                    admission.run.workspaceId !== workspace.workspaceId ||
                    admission.turn.threadId !== selectedThread.id) return;
                void refreshThreads();
              }}
              onArtifactOpen={workspaceAvailability.files && selectedThread.workspaceId === workspace.workspaceId ? (path) => {
                if (renderedThreadScope !== threadScope.current) return;
                setFileOpenRequest({
                  workspaceId: workspace.workspaceId,
                  grantedAt: workspace.grantedAt,
                  threadId: selectedThread.id,
                  path,
                });
                setRightPanelOpen(true);
              } : undefined}
              onReviewTurn={workspace.capabilities.includes("git") ? (turn) => {
                if (renderedThreadScope !== threadScope.current ||
                    turn.workspaceId !== workspace.workspaceId ||
                    turn.threadId !== selectedThread.id) return;
                savedReview.select(turn);
                setReviewSource({ key: reviewSourceKey, value: "turn-diff" });
                setRightPanelOpen(true);
              } : undefined}
            />
          ) : (
            <DesktopWorkspaceBootstrapHero
              ref={welcomeRef}
              showProjectChip={false}
              projectName={projectName}
              state={workspaceBootstrapState}
              threadLoadState={workspace?.readiness === "ready" ? threadLoadState : "ready"}
              renderProjectTrigger={projectName ? renderProjectTrigger : undefined}
              welcomeAction={
                <button type="button" onClick={() => startWithoutProject()} disabled={Boolean(projectChangeUnavailableReason)}
                  title={projectChangeUnavailableReason}>
                  {projectName ? "or start without a project" : "Start without a project"}
                </button>
              }
            >
              <DesktopComposer
                workspaceBar={
                  <DesktopComposerWorkspaceBar
                    active={active}
                    localMachine={localMachine}
                    onPlacementChange={onPlacementChange}
                    scopeKey={`unbound:${workspace?.workspaceId ?? "none"}:${workspace?.grantedAt ?? "none"}:${projects.intent?.workspaceId ?? "none"}`}
                    projectName={projectName}
                    renderProjectPicker={(chip) => renderProjectTrigger(projectChangeUnavailableReason, chip)}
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
                fileAvailability={{ available: false, reason: "Choose a project to browse its files." }}
                busy={false}
                layout="hero"
                submissionUnavailableReason={folderAccessNeedsRestore || workspace?.readiness !== "ready"
                    ? "Choose a project to send your message."
                    : workspaceAvailability.execution.available
                      ? "Open or create a task to send your message."
                      : workspaceAvailability.execution.reason}
                onConnectProvider={() => setSettingsTarget("connect-only")}
                onManageModels={() => setSettingsTarget("manage-models-only")}
                providerRevision={providerRevision}
                configurationOptions={turnConfigurationOptions}
                pendingConfiguration={null}
                pendingSelection={null}
              />
            </DesktopWorkspaceBootstrapHero>
          )}
          </DesktopWorkspaceNotices>
          </WorkspaceSummaryLayout>
        </WorkspaceFrame>
      </ClientShell>
      {active && projectSources ? (
        <DesktopProjectSources
          onClose={() => setProjectSources(null)}
          onBack={projectSources.back ? () => {
            setProjectSources(null);
            projectSources.back?.();
          } : undefined}
          onNewProject={(name) => void chooseWorkspace(false, { mode: "new-project", name })}
          onOpenFolder={() => void chooseWorkspace()}
          onCloneUrl={(url) => void chooseWorkspace(false, { mode: "clone-url", url })}
          onOpenGitHub={onOpenGitHub}
        />
      ) : null}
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
          isOpen={active && commitOpen && activeReviewSource === "turn-diff"}
          onClose={() => setCommitOpen(false)}
          client={appServerClient}
          selection={savedReview.selection}
          diff={savedReview.read.status === "ready" ? savedReview.read.diff : null}
          scope={reviewScope}
          publicationScope={publicationScopeKey}
          publication={!accountBusy && availablePublicationScope === publicationScopeKey ? publication : undefined}
          availability={
            sdkReady && environment.status === "ready" &&
            workspaceAvailability.commit
              ? { available: true }
              : { available: false, reason: "Committing saved changes is unavailable in this Desktop runtime." }
          }
        />
      ) : null}
      <DesktopSettingsDialog
        open={active && settingsTarget !== null}
        hostedAccount={hostedAccount}
        providerDialogVariant={settingsTarget === "general" ? null : settingsTarget}
        onUnarchiveThread={unarchiveThread}
        onClose={() => {
          setSettingsTarget(null);
          refreshProviderCredentials();
        }}
        onProviderCredentialsChanged={refreshProviderCredentials}
        client={appServerClient}
        ready={sdkReady}
        harnessScope={
          sdkReady && initialization?.client === appServerClient &&
          environment?.status === "ready" && environment.kind === "local" &&
          workspace?.readiness === "ready" && workspace.capabilities.includes("git")
            ? {
                client: initialization.client,
                environmentId: initialization.environmentId,
                workspaceId: workspace.workspaceId,
                grantedAt: workspace.grantedAt,
              }
            : null
        }
        build={build}
      />
    </>
  );
}
