import { DesktopSettingsScope } from "./DesktopSettingsScope";
import { PreviewComparison, usePreviewComparison } from "./DesktopPreviewComparison";
import { DesktopSavedReads } from "./DesktopSavedRead";
import { DesktopBranchPanel, localBranchSource } from "./DesktopBranchPicker";
import { DesktopFileOpenActions } from "./DesktopFileOpenActions";
import { DesktopProjectSources } from "./DesktopProjectSources";
import type { DesktopHostedAccountControls } from "./useDesktopHostedAccount";
import { useDesktopBrowserDraft } from "./DesktopBrowserDraft";
import {
  CloudAgentProvider,
  ClientShell,
  ClientShellLoading,
  readDevicePreferences,
  useRightSidebarWidth,
  clampRightSidebarWidth,
  EnvironmentSummaryMenu,
  WorkspaceReviewControls,
  SubagentWorkspace, WorkspaceFrame,
  WorkspaceSummaryLayout,
  WorkspaceTopBar,
  type DeviceAgentRequest,
  type SettingsSection,
  type SetupChat,
  useChatImageAttachmentDraft,
} from "@legioncode/client-ui";
import { AppServerClientError, createAppServerClient, type AppServerClient } from "@legioncode/sdk";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppServerEnvironmentSnapshot } from "@repo/platform-protocol";
import type { Thread } from "@repo/platform-protocol";

import type {
  DesktopBuildInfo,
  WorkspacePickRequest,
  WorkspaceSelection,
} from "../../shared/desktop-api";
import { DesktopLocalPublicationReplySchema, type DesktopLocalPublicationScope } from "../../shared/local-publication";
import { createHostedDesktopClient } from "./createHostedDesktopClient";
import { useProjectNavigation } from "./DesktopProjectNavigation";
import { DesktopWorkspaceToast, type WorkspaceNotice } from "./DesktopWorkspaceToast";
import { DesktopSidebar } from "./DesktopSidebar";
import { useDesktopWorkspacePicker } from "./useDesktopWorkspacePicker";
import { acquireDesktopWorkspaceAccess, type DesktopWorkspaceAccessSource } from "./desktop-workspace-access";
import { desktopWorkspaceAvailability } from "./desktop-workspace-availability";
import { DesktopRightPanel, type OpenLocalAgent } from "./DesktopRightPanel";
import { DesktopWorkspaceFilesMount } from "./DesktopWorkspaceFilesMount";
import { DesktopConversation } from "./DesktopConversation";
import { DesktopComposer } from "./DesktopComposer";
import { DesktopComposerWorkspaceBar } from "./DesktopComposerWorkspaceBar";
import { DesktopLinkedWorktreePicker } from "./DesktopLinkedWorktreePicker";
import { useDesktopProjectNavigation, type DesktopProjectIntent } from "./useDesktopProjectNavigation";
import type { WorktreeJob, WorktreeLaunch } from "./desktop-worktree-launch";
import { childBuildDraft, isDelegatedWorktree, useLocalDelegations } from "./DesktopLocalDelegation";
import { DesktopThreadDraftContext, useDesktopDraftScope, useDesktopComposerDraft, type DesktopComposerDraftValue, type DesktopComposerDraftHandoff } from "./useDesktopComposerDraft";
import { useDesktopPendingTitleProjectionRefresh } from "./useDesktopPendingTitleProjectionRefresh";
import { DesktopWorkspaceReview } from "./DesktopWorkspaceReview";
import type { DesktopReviewSource } from "@legioncode/client-ui/review";
import { DesktopSavedCommitDialog, type DesktopSavedPublication } from "./DesktopSavedCommitDialog";
import { useDesktopSavedReviewSelection, type DesktopSavedReviewTurn } from "./useDesktopSavedReviewSelection";
import { DesktopWorkspaceBootstrapHero, useDesktopWorkspaceBootstrap } from "./DesktopWorkspaceBootstrap";
import { useDesktopPickerHarnesses } from "./useDesktopPickerHarnesses";

type ThreadLoadState = "loading" | "ready" | "error";

const DesktopSettingsDialog = lazy(async () => ({
  default: (await import("./DesktopSettingsDialog")).DesktopSettingsDialog,
}));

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

function workspaceAccessMessage(error: unknown): string {
  if (!(error instanceof AppServerClientError) || !error.serverError) {
    return "Couldn’t confirm folder access. Try again.";
  }
  const metadata = "metadata" in error.serverError ? error.serverError.metadata : undefined;
  switch (metadata?.reason) {
    case "protected_scope_overlap": return "Choose a project outside LegionCode’s application and data folders.";
    case "repository_root_mismatch": return "Choose the root folder of the Git repository.";
    case "metadata_identity_changed": return "The repository changed. Choose its original folder again.";
    case "git_executable_unavailable": return "Git is unavailable. Install Git and try again.";
  }
  if (metadata?.nodeCode === "ENOENT") return "The folder couldn’t be found. Check its location.";
  if (metadata?.nodeCode === "EACCES" || metadata?.nodeCode === "EPERM") return "Allow LegionCode to access this folder and try again.";
  if ("operationCode" in error.serverError && error.serverError.operationCode === "workspace_grant_git_probe") return "Couldn’t verify this Git repository. Check Git and try again.";
  return "Couldn’t open this folder. Check access and try again.";
}

function unboundReviewDraftScope(workspace: { workspaceId: string; grantedAt: string }) {
  return JSON.stringify(["workspace-review-draft", workspace.workspaceId, workspace.grantedAt]);
}

export function DesktopLocalWorkspace({ children, build, hostedAccount, active = true, onPlacementChange, nativeOpenRequest }: {
  children?: React.ReactNode;
  build: DesktopBuildInfo | null;
  hostedAccount: DesktopHostedAccountControls;
  active?: boolean;
  onPlacementChange?: (placement: "local" | "cloud") => void;
  nativeOpenRequest?: { request: WorkspacePickRequest } | null;
}): React.JSX.Element {
  const navigation = useProjectNavigation();
  const lastNativeOpenRequest = useRef<typeof nativeOpenRequest>(null);
  const selectionRequest = useRef(0);
  const openingThread = useRef<AbortController | null>(null);
  useEffect(() => () => openingThread.current?.abort(), []);
  const threadScope = useRef(0);
  const threadListRequest = useRef(0);
  const [environment, setEnvironment] =
    useState<AppServerEnvironmentSnapshot | null>(null);
  const [workspacePickerOpen, setWorkspacePickerOpen] = useState(false);
  const [worktreePickerScope, setWorktreePickerScope] = useState<number | null>(null);
  const [workspaceUnconfirmed, setWorkspaceUnconfirmed] = useState(false);
  const [notice, setNotice] = useState<WorkspaceNotice | null>(null);
  const dismissNotice = useCallback(() => setNotice(null), []);
  const [threads, setThreads] = useState<Thread[]>([]);
  const [threadLoadState, setThreadLoadState] =
    useState<ThreadLoadState>("loading");
  const [selectedThread, setSelectedThread] = useState<Thread | null>(null);
  // Keep the harness portal mounted after the first visit, even while hidden.
  const [deviceAgent, setDeviceAgent] = useState<DeviceAgentRequest>();
  const [settingsTarget, setSettingsTarget] = useState<SettingsSection | null>();
  const [providerRevision, setProviderRevision] = useState(0);
  const [commitOpen, setCommitOpen] = useState(false);
  const account = hostedAccount.snapshot;
  const publicationAccountId = account?.state === "signed_in" ? account.account?.id : undefined;
  const publicationTarget = account?.target;
  const publicationGeneration = account?.generation;
  const publicationScope = useMemo(() => publicationTarget && publicationAccountId && publicationGeneration !== undefined
    ? { target: publicationTarget, accountId: publicationAccountId, generation: publicationGeneration } : null,
  [publicationTarget, publicationAccountId, publicationGeneration]);
  const publicationScopeKey = publicationScope === null ? null : JSON.stringify(publicationScope);
  const publication = useMemo(() => publicationScope ? createLocalPublication(publicationScope) : undefined, [publicationScope]);
  const [availablePublicationScope, setAvailablePublicationScope] = useState<string | null>(null);
  const accountBusy = hostedAccount.busy;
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
  const [rightPanelOpen, setRightPanelOpen] = useState(
    () => window.matchMedia("(min-width: 1280px)").matches,
  );
  const [rightPanelWidth, setRightPanelWidth] = useRightSidebarWidth();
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
  const sectionDraft = useRef<(id: string) => void>(undefined);
  useEffect(() => { sectionDraft.current = undefined; }, [active, navigation.cloud.accountKey]);
  const [pendingThreadSelections, setPendingThreadSelections] = useState(0);
  const [newDraftRequested, setNewDraftRequested] = useState(false);
  const drafts = useDesktopComposerDraft();
  const delegation = useLocalDelegations();
  const savedDrafts = useRef(new Map<string, DesktopComposerDraftHandoff>());
  const draftSequence = useRef(0);
  function rememberDraft(key: string, thread: Thread, value: DesktopComposerDraftValue) {
    const saved = {
      id: --draftSequence.current, threadId: thread.id, workspaceId: thread.workspaceId, value,
      consume() {
        if (savedDrafts.current.get(key) === saved) savedDrafts.current.delete(key);
      },
    };
    savedDrafts.current.set(key, saved);
  }
  const [threadActionFailed, setThreadActionFailed] = useState(false);
  function setThreadError(message: string | null) {
    setThreadActionFailed(Boolean(message));
    setNotice(message ? { message } : null);
  }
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
      setWorkspaceUnconfirmed(false);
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
          projectName: workspace.displayName,
          grantedAt: workspace.grantedAt,
        }
      : null,
    [sdkReady, initialization, appServerClient, environment, workspace],
  );
  const launchAgent = useCallback<OpenLocalAgent>((...args) => agentLauncher.current?.(...args) ?? false, []);
  const pickerHarnesses = useDesktopPickerHarnesses(active && sdkReady, providerRevision, launchAgent);

  const [unboundGrant, setUnboundGrant] = useState<typeof workspace>(null);
  const projectless = Boolean(unboundGrant && !selectedThread && unboundGrant.workspaceId === workspace?.workspaceId &&
    unboundGrant.grantedAt === workspace.grantedAt);
  useEffect(() => { if (!projectless) setUnboundGrant(null); }, [projectless]);
  const boundDraft = workspace?.readiness === "ready" && sdkReady && selectedThread;
  const draftOwner = JSON.stringify([account?.target, account?.account?.id, account?.generation, initialization?.environmentId]);
  const threadDraft = useDesktopDraftScope(draftOwner, workspace?.grantedAt, selectedThread);
  const draftScope = boundDraft ? `${boundDraft.workspaceId}:${workspace.grantedAt}:${boundDraft.id}` : "welcome";
  const reviewDraftScope = !boundDraft && workspace?.readiness === "ready"
    ? unboundReviewDraftScope(workspace) : draftScope;
  const browserDrafts = useDesktopBrowserDraft(draftScope, reviewDraftScope);
  const imageDraft = useChatImageAttachmentDraft(false, [], { scopeKey: draftScope, viewActive: active });
  const workspaceAvailability = desktopWorkspaceAvailability(environment, workspace, sdkReady && !workspaceUnconfirmed, serverTurnConfiguration);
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
  const reconnecting = !sdkReady || workspaceBootstrapState.status === "loading" ||
    workspaceBootstrapState.status === "connecting" || projects.status === "loading";
  const sidebarThreads = useMemo(() => {
    const metadata = new Map((projects.navigation?.threads ?? []).map((thread) => [thread.id, thread]));
    for (const thread of threads) {
      const navigation = metadata.get(thread.id);
      metadata.set(thread.id, navigation?.activity
        ? { ...thread, activity: navigation.activity, activityContext: navigation.activityContext }
        : thread);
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
  const [comparison, setComparison] = useState<{ key: string; ref?: string }>();
  const reviewSourceKey = JSON.stringify([workspace?.workspaceId, workspace?.grantedAt, selectedThread?.id]);
  const [confirmedSummaryKey, setConfirmedSummaryKey] = useState<string | null>(null);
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

  useEffect(() => {
    setDeviceAgent(undefined);
    setSettingsTarget(target => target === undefined ? undefined : null);
  }, [workspace?.workspaceId, workspace?.grantedAt, workspace?.readiness]);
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
      selectedThread || projectless ||
      threadActionFailed || workspaceUnconfirmed ||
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
    threadActionFailed,
    workspaceUnconfirmed,
    threads,
    drafts.hasUnboundDraft,
    browserDrafts.draft.entries.length,
    imageDraft.attachments.length,
    imageDraft.isReading,
    newDraftRequested, projectless,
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
    const place = sectionDraft.current;
    sectionDraft.current = undefined;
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
      place?.(created.id);
      if (request === selectionRequest.current) {
        if (!drafts.adoptCreatedThread(ticket, created, turnConfigurationOptions)) return;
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

  function startNewTask(workspaceSelectionId?: string, place?: (id: string) => void): void {
    if (workspaceSelectionId && reconnecting) {
      setNotice({ message: "Wait for Desktop to reconnect before opening a project." });
      return;
    }
    closeCompactSidebar();
    if (workspaceCommand.current || workspacePickerActive.current || creatingThread.current) return;
    sectionDraft.current = place;
    if (workspaceUnconfirmed && !workspaceSelectionId && workspace) workspaceSelectionId = workspace.workspaceId;
    if (workspaceSelectionId && (workspaceUnconfirmed || workspace?.workspaceId !== workspaceSelectionId || workspace.readiness !== "ready")) {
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

  async function openThread(threadId: string, granted = workspaceUnconfirmed ? null : workspace): Promise<void> {
    if (workspaceCommand.current || workspacePickerActive.current) return;
    const knownThread = sidebarThreads.find((thread) => thread.id === threadId);
    if (!knownThread) return;
    sectionDraft.current = undefined;
    openingThread.current?.abort();
    openingThread.current = null;
    if (granted?.readiness !== "ready" || knownThread.workspaceId !== granted.workspaceId) {
      await requestProjectAccess({ workspaceId: knownThread.workspaceId, action: { kind: "open", threadId: knownThread.id } });
      return;
    }
    const scope = threadScope.current;
    drafts.cancelHandoff();
    setNewDraftRequested(false);
    const request = ++selectionRequest.current;
    setThreadError(null);
    if (!appServerClient || !sdkReady) return;
    // Only the current grant's authorized list contains full thread records.
    // Navigation metadata from another project still needs an explicit read.
    // The conversation independently authorizes each fresh history window.
    const listed = workspace?.readiness === "ready" && workspace.workspaceId === granted.workspaceId &&
      workspace.grantedAt === granted.grantedAt && threadLoadState === "ready"
      ? threads.find((item) => item.id === threadId && item.workspaceId === granted.workspaceId) : null;
    if (listed && listed.status !== "archived") {
      setSelectedThread(listed);
      return;
    }
    const controller = new AbortController();
    openingThread.current = controller;
    setPendingThreadSelections((count) => count + 1);
    try {
      const opened = await appServerClient.getThread(knownThread.id, controller.signal);
      if (scope !== threadScope.current || request !== selectionRequest.current) return;
      if (opened.id !== knownThread.id || opened.workspaceId !== granted.workspaceId) {
        setThreadError("The task does not belong to the granted project.");
        return;
      }
      setSelectedThread(opened);
    } catch {
      if (!controller.signal.aborted && scope === threadScope.current && request === selectionRequest.current) {
        setThreadError("The local thread could not be opened.");
      }
    } finally {
      if (openingThread.current === controller) openingThread.current = null;
      setPendingThreadSelections((count) => count - 1);
    }
  }

  function threadMutationUnavailableReason(threadId: string): string | undefined {
    const thread = sidebarThreads.find((item) => item.id === threadId);
    if (reconnecting) return "Wait for Desktop to reconnect.";
    if (!thread) return "The local task is unavailable.";
    if (!sdkReady || workspaceBusy || workspaceCommand.current || workspacePickerActive.current) {
      return "Task actions are unavailable while project access is changing.";
    }
    return undefined;
  }

  async function renameThread(threadId: string, title: string): Promise<void> {
    const unavailableReason = threadMutationUnavailableReason(threadId);
    if (unavailableReason) {
      setThreadError(unavailableReason);
      throw new Error(unavailableReason);
    }
    const known = sidebarThreads.find(thread => thread.id === threadId);
    if (!known || !appServerClient) throw new Error("The local chat is unavailable.");
    const scope = threadScope.current;
    try {
      const renamed = await appServerClient.renameThread(known.id, title);
      if (renamed.id !== known.id || renamed.workspaceId !== known.workspaceId)
        throw new Error("The chat scope changed.");
      // Sidebar receipts contain metadata only. Preserve any newer live turn state.
      if (scope === threadScope.current) {
        const merge = (thread: Thread): Thread =>
          thread.id !== renamed.id || thread.workspaceId !== renamed.workspaceId || thread.titleVersion > renamed.titleVersion
            ? thread
            : { ...thread, title: renamed.title, titleVersion: renamed.titleVersion, titleSource: renamed.titleSource,
                titleStatus: renamed.titleStatus, updatedAt: thread.updatedAt > renamed.updatedAt ? thread.updatedAt : renamed.updatedAt };
        setThreads(current => current.map(merge));
        setSelectedThread(current => current && merge(current));
      }
      await projects.refresh(true);
    } catch {
      throw new Error("Could not rename this chat. Try again.");
    }
  }

  async function organizeThread(
    threadId: string,
    command: "pinThread" | "unpinThread" | "archiveThread" | "unarchiveThread",
    source?: "drop",
  ): Promise<void> {
    const thread = sidebarThreads.find((item) => item.id === threadId);
    const reason = threadMutationUnavailableReason(threadId);
    if (reason || !thread || !appServerClient) {
      const message = reason ?? "The local task is unavailable.";
      setThreadError(message);
      if (command === "unarchiveThread" || source === "drop") throw new Error(message);
      return;
    }
    const scope = threadScope.current;
    setThreadError(null);
    try {
      const updated = await appServerClient[command](thread.id);
      if (updated.id !== thread.id || updated.workspaceId !== thread.workspaceId)
        throw new Error("The task scope changed.");
      // Only merge organization fields into an open conversation. Navigation
      // receipts have no runtime summary and the folder may already be offline.
      if (scope === threadScope.current && workspace?.workspaceId === thread.workspaceId) {
        const merge = (current: Thread): Thread => current.id !== updated.id ? current : {
          ...current, pinnedAt: updated.pinnedAt, archivedAt: updated.archivedAt,
          status: updated.status, updatedAt: updated.updatedAt,
        };
        setThreads((current) => current.map(merge));
        setSelectedThread((current) => current && merge(current));
      }
      await projects.refresh();
    } catch {
      const message = "The local task could not be updated. Try again.";
      if (scope === threadScope.current) setThreadError(message);
      if (command === "unarchiveThread" || source === "drop") throw new Error(message);
    }
  }

  async function setThreadActivityReview(threadId: string, terminalTurnId: string, settled: boolean): Promise<void> {
    const unavailableReason = threadMutationUnavailableReason(threadId);
    if (unavailableReason) throw new Error(unavailableReason);
    const thread = sidebarThreads.find((item) => item.id === threadId);
    if (!thread || !appServerClient) throw new Error("Load this project's tasks before changing them.");
    const scope = threadScope.current;
    const updated = await appServerClient.setThreadActivityReview({
      threadId: thread.id, terminalTurnId, settled,
    });
    if (updated.id !== thread.id || updated.workspaceId !== thread.workspaceId ||
        (settled ? updated.activityReview?.turnId !== terminalTurnId : updated.activityReview != null)) {
      throw new Error("The local review no longer matches this turn.");
    }
    projects.applyReview(updated);
    if (scope !== threadScope.current) return;
    setThreads((current) => current.map((item) => item.id === updated.id
      ? { ...item, activityReview: updated.activityReview }
      : item));
    setSelectedThread((current) => current?.id === updated.id
      ? { ...current, activityReview: updated.activityReview }
      : current);
  }

  const [projectSourcesOpen, setProjectSourcesOpen] = useState<false | "new-project" | "git-url">(false);
  useEffect(() => {
    if (!active || !sdkReady) setProjectSourcesOpen(false);
  }, [active, sdkReady]);
  const chooseWorkspace = useDesktopWorkspacePicker({
    enabled: active && sdkReady,
    commandActive: workspaceCommand,
    pickerActive: workspacePickerActive,
    onOpenChange: setWorkspacePickerOpen,
    onStart: (preserveProjectIntent) => {
      setRetainedSelectionRetry(null);
      if (!preserveProjectIntent) projects.clear();
      dismissNotice();
    },
    onPicked: grantWorkspace,
    onError: (request) => setNotice(request && request !== "open-folder"
      ? { message: request.mode === "managed-worktree"
        ? "Worktree unavailable. Check the saved grant, committed HEAD and Storage location. Inspect that folder before retrying."
        : "Couldn’t open the project. Check the repository and destination folder." }
      : { message: "Couldn’t open the folder picker.", action: "folder" }),
  });

  async function grantWorkspace(selection: WorkspaceSelection): Promise<void> {
    await changeWorkspace({ kind: "folder", selection });
  }

  async function changeWorkspace(source: DesktopWorkspaceAccessSource,
    job?: WorktreeJob): Promise<void> {
    if (!active || !sdkReady || !appServerClient || workspaceCommand.current) return;
    const client = appServerClient;
    const retainedSource = source.kind === "retained" ? Object.freeze({ ...source }) : null;
    setRetainedSelectionRetry(null);
    workspaceCommand.current = true;
    setWorkspaceBusy(true);
    dismissNotice();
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
        if (!projects.navigation?.projects.find(item => item.workspaceId === intent.workspaceId)?.displayName) {
          setNotice({ message: "Couldn’t verify project access.", action: "selection" });
        }
        setRetainedSelectionRetry({ client, scope: commandScope, selection: commandSelection, intent, source: retainedSource });
        return;
      }
      // A failed switch can leave the old grant intact, or fail after publication.
      // Only resume the mounted conversation for the very same verified grant.
      if (workspace?.readiness === "ready") {
        const current = await client.getWorkspaceGrant().catch(() => null);
        if (!isCurrent()) return;
        const confirmed = current?.readiness === "ready" &&
          current.workspaceId === workspace.workspaceId && current.grantedAt === workspace.grantedAt;
        setWorkspaceUnconfirmed(!confirmed);
        if (confirmed) {
          setWorkspace(current);
          if (threadLoadState === "loading") void refreshThreads();
        }
      }
      setNotice({ message: workspaceAccessMessage(error), action: intent ? undefined : "folder" });
      return;
    } finally {
      workspaceCommand.current = false;
      setWorkspaceBusy(false);
    }

    if (!isCurrent() || result.status === "superseded") return;
    if (result.status === "grant-required") {
      // The recovery view explains which folder is needed before the native
      // picker opens and retains the exact chat intent if the user cancels.
      if (intent?.action.kind === "create") await chooseWorkspace(true);
      else if (!intent) setNotice({ message: "Choose the worktree folder to restore access.", action: "folder" });
      return;
    }
    const granted = result.grant;
    threadScope.current += 1;
    selectionRequest.current += 1;
    threadListRequest.current += 1;
    setSelectedThread(null);
    setThreadError(null);
    setThreads([]);
    setWorkspaceUnconfirmed(false);
    setWorkspace(granted);
    closeCompactSidebar();
    void projects.refresh();
    if (job) {
      rememberDraft(draftScope, job.parent, job.readDraft());
      if (!job.prepare) delegation.pendingTasks.set(draftScope, job.task);
      if (granted.workspaceId === job.parent.workspaceId || !isDelegatedWorktree(workspace, granted)) {
        setThreadError("Could not verify the isolated worktree. No task was sent. Reopen the parent chat from Projects.");
        return;
      }
      const scope = threadScope.current;
      const selection = selectionRequest.current;
      const current = () => scope === threadScope.current && selection === selectionRequest.current &&
        workspaceAccessContext.current.client === client && workspaceAccessContext.current.enabled;
      try {
        const child = await client.createThread(undefined, { workspaceId: granted.workspaceId, grantedAt: granted.grantedAt });
        if (child.workspaceId !== granted.workspaceId || child.userId !== job.parent.userId ||
            child.id === job.parent.id || child.status !== "active") throw new Error("Invalid subagent thread");
        const childScope = `${granted.workspaceId}:${granted.grantedAt}:${child.id}`;
        if (!job.prepare) {
          rememberDraft(childScope, child, childBuildDraft(job.task));
          delegation.pendingTasks.delete(draftScope);
        }
        try {
          await delegation.record(job.parent, child);
        } catch {
          if (job.prepare) throw new Error("Unconfirmed parent link");
          if (current()) setNotice({ message: "Couldn’t save the parent link. Both chats remain available in Projects." });
        }
        if (!current()) return;
        if (job.prepare) {
          await job.prepare(child, granted);
          if (!current()) return;
          rememberDraft(childScope, child, childBuildDraft("/worktree " + job.task));
        }
        setNewDraftRequested(false);
        setSelectedThread(child);
        await refreshThreads(child.id);
      } catch {
        if (current()) setThreadError(job.prepare
          ? "Couldn’t verify the worktree chat, access or provider. No task was sent. Check Projects and the original draft."
          : "Couldn’t confirm the subagent chat. Check this worktree in Projects before retrying. No task was sent.");
      }
      return;
    }
    if (intent && projects.currentIntent.current === intent) {
      if (granted.workspaceId !== intent.workspaceId || granted.readiness !== "ready") {
        setThreadError("The selected folder belongs to a different project.");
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
        setWorkspaceUnconfirmed(false);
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
    if (!active || !sdkReady || workspaceBootstrapState.status === "loading" || workspaceBusy || workspacePickerOpen || !nativeOpenRequest || nativeOpenRequest === lastNativeOpenRequest.current) return;
    lastNativeOpenRequest.current = nativeOpenRequest;
    void chooseWorkspace(false, nativeOpenRequest.request);
  }, [active, sdkReady, workspaceBootstrapState.status, workspaceBusy, workspacePickerOpen, nativeOpenRequest, chooseWorkspace]);

  const commandExecution =
    sdkReady && initialization?.client === appServerClient &&
    environment?.kind === "local" && environment.status === "ready" &&
    workspaceBootstrapState.status === "ready" && workspace?.readiness === "ready" &&
    workspaceAvailability.execution.available &&
    !projects.intent && !workspaceBusy && !workspacePickerOpen
      ? turnConfigurationOptions?.commandExecution
      : undefined;

  const renderedThreadScope = threadScope.current;
  const worktreesAvailable = sdkReady && !projects.intent && !workspaceBusy &&
    !workspacePickerOpen && pendingThreadSelections === 0 &&
    initialization?.client === appServerClient && workspaceAvailability.worktrees;
  const canBrowseWorktrees = active && worktreesAvailable;
  const selectionAtRender = selectionRequest.current;
  const worktreeLaunch: WorktreeLaunch | undefined = canBrowseWorktrees && !workspaceUnconfirmed &&
    workspace?.repositoryIdentity && selectedThread?.status === "active" && workspaceAvailability.execution.available &&
    turnConfigurationOptions?.modes.includes("build") ? {
      grant: workspace,
      parent: delegation.links?.find(link => link.child.workspaceId === workspace.workspaceId &&
        link.child.id === selectedThread.id)?.parent,
      current: () => renderedThreadScope === threadScope.current && selectionAtRender === selectionRequest.current &&
        !workspaceCommand.current && !workspacePickerActive.current && !projects.currentIntent.current,
      create: job => chooseWorkspace(false, {
        mode: "managed-worktree", purpose: "delegate", workspaceId: workspace.workspaceId, grantedAt: workspace.grantedAt,
      }, async picked => {
        if (renderedThreadScope !== threadScope.current || selectionAtRender !== selectionRequest.current) {
          setNotice({ message: "Chat changed. Check Storage for the new worktree. No task was sent." });
          return;
        }
        await changeWorkspace({ kind: "folder", selection: picked }, job);
      }),
    } : undefined;
  useEffect(() => {
    if (!canBrowseWorktrees) setWorktreePickerScope(null);
  }, [canBrowseWorktrees]);
  // Use only the signed-in account's active Cloud projects. An unmatched
  // folder keeps the last Cloud project visible by name in the submenu.
  const { cloud, lists } = navigation;
  const linkedProject = !projectless && lists.selectedLocal ? lists.localToCloud.get(lists.selectedLocal) : undefined;
  const targetId = linkedProject ?? lists.selectedCloud ?? cloud.sessions.workspaceSelection?.workspaceId;
  const cloudProject = active ? cloud.projectItems.find(item => item.id === targetId) : undefined;
  const cloudWorkspace = cloudProject?.id;
  const cloudBinding = cloud.binding;
  const cloudClient = useMemo(() => cloudBinding && cloudWorkspace && build
    ? createHostedDesktopClient({ ...cloudBinding, expectedWorkspaceId: cloudWorkspace }, { clientVersion: build.version })
    : null, [cloudBinding, cloudWorkspace, build]);
  const environments = cloudClient && cloudWorkspace ? {
    project: {
      client: cloudClient, workspaceId: cloudWorkspace, scopeKey: JSON.stringify([cloud.accountKey, cloudWorkspace]),
      openSetup: async (chat: SetupChat) => {
        await cloud.startSetup(chat);
        navigation.openSavedSetup();
      },
    },
  } : undefined;
  const cloudProjects = cloudBinding ? {
    items: cloud.projectItems, loading: cloud.sessions.loading,
    onOpen: (id?: string) => navigation.open("cloud", id ? { kind: "project", id } : { kind: "picker" }),
  } : undefined;
  const bootstrapError = workspaceBootstrapState.status === "error" ? workspaceBootstrapState.message : null;
  useEffect(() => {
    if (bootstrapError) setNotice({ message: bootstrapError, action: "bootstrap" });
    else if (projects.status === "error") setNotice({ message: "Couldn’t load local projects.", action: "projects" });
    else if (threadLoadState === "error") setNotice({ message: "Couldn’t load chats for this project.", action: "threads" });
    else setNotice(current => current?.action === "bootstrap" || current?.action === "projects" ||
      current?.action === "threads" ? null : current);
  }, [bootstrapError, projects.status, threadLoadState]);

  const branchWorkspace = active && workspaceAvailability.gitReads && !projects.intent && !projectless && workspace?.branch
    ? workspace.workspaceId : null;
  const branchSource = useMemo(() => appServerClient && branchWorkspace
    ? localBranchSource(() => appServerClient.listGitComparisonRefs({ workspaceId: branchWorkspace }))
    : null, [appServerClient, branchWorkspace, workspace?.grantedAt, workspace?.branch]);

  const localChatIdentity = build && environment && active && sdkReady && selectedThread?.status === "active" && workspace?.readiness === "ready" &&
    selectedThread.workspaceId === workspace.workspaceId && !workspaceUnconfirmed && !projects.intent
      ? JSON.stringify([cloud.accountKey, workspace.workspaceId, workspace.grantedAt, selectedThread.id]) : null;
  const previewComparison = usePreviewComparison(localChatIdentity);

  const projectChangeUnavailableReason = !sdkReady || environment?.status !== "ready"
    ? "Reconnect Desktop before changing projects."
    : workspaceBusy || workspacePickerOpen || pendingThreadSelections > 0 ||
      workspaceBootstrapState.status === "connecting" || workspaceBootstrapState.status === "loading"
      ? "Wait for project access to finish before changing projects."
      : undefined;

  const device = useMemo(() => ({
    client: sdkReady ? appServerClient : null,
    workspace: sdkReady && !workspaceUnconfirmed && workspace?.readiness === "ready" ? workspace : null,
    commandExecution, worktreesAvailable: worktreesAvailable && !projectChangeUnavailableReason,
  }), [sdkReady, appServerClient, workspaceUnconfirmed, workspace, commandExecution, worktreesAvailable, projectChangeUnavailableReason]);
  const layout = (local: React.ReactNode) => (
    <DesktopSettingsScope.Provider value={device}>
      <div hidden={!active} inert={!active} className="h-full min-h-0">{local}</div>
      {children}
    </DesktopSettingsScope.Provider>
  );
  if (!build || !environment) return layout(<ClientShellLoading label="Loading Desktop" />);

  const localMachine = {
    name: build.machineName,
    platformLabel: build.platform === "darwin" ? "This Mac" : "This computer",
  };
  const pendingProject = projects.intent && projects.navigation?.projects.find(item => item.workspaceId === projects.intent?.workspaceId);
  const canRetry = environment.status === "ready" && !workspaceBusy && !workspacePickerOpen && pendingThreadSelections === 0;
  function retryNotice(action: NonNullable<WorkspaceNotice["action"]>) {
    if (!canRetry) return;
    dismissNotice();
    switch (action) {
      case "folder": void chooseWorkspace(Boolean(projects.intent)); break;
      case "bootstrap": retryWorkspaceRead(); break;
      case "threads": void refreshThreads(); break;
      case "projects": void projects.refresh(); break;
      case "selection": retryRetainedSelection?.(); break;
    }
  }
  const pendingAction = projects.intent?.action;
  const pendingChat = pendingAction?.kind === "open" ? sidebarThreads.find(item => item.id === pendingAction.threadId) : undefined;
  const branchPicker = workspace?.branch && branchSource ? {
    branch: workspace.branch,
    compare: true,
    ...branchSource,
    onSelect: (ref: string) => {
      setComparison({ key: reviewSourceKey, ref });
      setReviewSource({ key: reviewSourceKey, value: "branch-changes" });
      setRightPanelOpen(true);
      setChangesRequestId(id => id + 1);
    },
  } : undefined;
  const projectChoices = {
    environments, cloudProjects,
    branchPicker,
    onNoProject: () => {
      if (!active || projectChangeUnavailableReason || creatingThread.current || workspaceCommand.current) return;
      selectionRequest.current += 1;
      projects.clear();
      setUnboundGrant(workspace);
      setSelectedThread(null);
      setRightPanelOpen(false);
      setThreadError(null);
    },
    onClone: () => setProjectSourcesOpen("git-url"),
    onOpenFolder: () => void chooseWorkspace(),
    onWorktrees: !projectless && canBrowseWorktrees ? () => setWorktreePickerScope(threadScope.current) : undefined,
    currentProject: projectless ? undefined : projects.intent?.workspaceId ?? workspace?.workspaceId,
    projects: (projects.navigation?.projects ?? [])
      .filter(item => item.association === "known")
      .map(item => ({ id: item.workspaceId, label: item.displayName ?? "Local folder" })),
    onSelect: (id: string) => {
      if (active && !projectChangeUnavailableReason && (workspaceUnconfirmed || projects.intent || id !== workspace?.workspaceId || !selectedThread))
        startNewTask(id, sectionDraft.current);
    },
  };
  const openComposerProjectPicker = () => {
    if (!active || projectChangeUnavailableReason || workspaceCommand.current || workspacePickerActive.current) return;
    setProjectSourcesOpen("new-project");
  };

  const openLocalFolder = () => {
    if (canBrowseWorktrees && readDevicePreferences().projectPicker === "worktrees") {
      setWorktreePickerScope(threadScope.current);
    } else {
      void chooseWorkspace();
    }
  };

  const environmentSummary = (onOpenChanges: () => void) => {
    if (!active || !sdkReady || !selectedThread ||
        !(confirmedSummaryKey === reviewSourceKey || selectedThread.activeRunId ||
          selectedThread.activeLeafItemId || selectedThread.lastTerminalTurnId)) return null;
    if (selectedThread.workspaceId !== workspace?.workspaceId ||
        workspace.readiness !== "ready" || projects.intent || workspaceBusy || workspacePickerOpen || workspaceUnconfirmed) return null;
    return (
      <EnvironmentSummaryMenu
        key={reviewSourceKey}
        enableKeyboardShortcut
        location={{ kind: "local", name: localMachine.name, actions: (
          <DesktopFileOpenActions key={workspace.workspaceId} computer={localMachine.name} file={{ workspaceId: workspace.workspaceId, path: "." }} />
        ) }}
        repo={{ default_branch: workspace.branch ?? "" }}
        branch={workspace.branch ?? ""}
        readOnlyBranch={Boolean(workspace.branch)}
        onBranchChange={branchPicker?.onSelect}
        renderBranchPanel={branchPicker ? context => <DesktopBranchPanel {...context} {...branchPicker} /> : undefined}
        reviewFiles={savedScopeActive ? (savedReview.read.status === "ready" ? savedReview.read.diff?.files ?? [] : []) : undefined}
        onOpenChanges={(workspace.capabilities.includes("git") && savedReview.selection) || workspaceAvailability.gitReads ? onOpenChanges : undefined}
        onOpenCommit={
          savedScopeActive &&
          sdkReady && environment.status === "ready" &&
          workspaceAvailability.commit &&
          savedReview.read.status === "ready" && savedReview.read.diff?.files.length
            ? () => setCommitOpen(true)
            : undefined
        }
        pullRequestResult={null}
      />
    );
  };

  function closeCompactSidebar(): void {
    if (window.matchMedia("(max-width: 1023px)").matches) setSidebarOpen(false);
  }

  return layout(
    <>
      {active && notice && (!notice.action || canRetry) && (
        <DesktopWorkspaceToast notice={notice} onAction={retryNotice} onDismiss={dismissNotice} />
      )}
      <ClientShell
        environment={environment.status === "ready" ? undefined : environment}
        onEnvironmentRetry={() => void window.desktop.restartEnvironment()}
      >
        <PreviewComparison.Provider value={previewComparison}>
        <DesktopSavedReads thread={selectedThread ? "local/" + selectedThread.id : undefined} scope={JSON.stringify([workspace?.workspaceId, workspace?.grantedAt, selectedThread?.id])} show={setRightPanelOpen}>
        <SubagentWorkspace scope={JSON.stringify([active, cloud.accountKey, workspace?.workspaceId, workspace?.grantedAt, selectedThread?.id])} show={() => setRightPanelOpen(true)}>
        <WorkspaceFrame
          environmentProject={environments?.project}
          onShowRightPanel={() => setRightPanelOpen(true)}
          className="desktop-workspace-frame"
          sidebarOpen={active && sidebarOpen}
          onSidebarOpenChange={setSidebarOpen}
          sidebar={
            <DesktopSidebar
              localMachineName={localMachine.name}
              workspace={workspace}
              reconnecting={reconnecting}
              projects={projects.navigation?.projects}
              threads={sidebarThreads}
              selectedThreadId={selectedThread?.id ?? null}
              loadState={projects.status === "loading" && !bootstrapError ? "loading" : "ready"}
              canManageWorkspace={(id) => sdkReady && !workspaceBusy && Boolean(projects.navigation?.projects.some((project) => project.workspaceId === id))}
              onRemoveWorkspace={removeProject}
              onOpenWorktrees={(id, grant) => {
                if (canBrowseWorktrees && !projectChangeUnavailableReason && !projects.currentIntent.current &&
                  workspace && workspace.workspaceId === id && workspace.grantedAt === grant && threadScope.current === renderedThreadScope)
                  setWorktreePickerScope(renderedThreadScope);
              }}
              onOpenDeviceAgent={request => {
                closeCompactSidebar();
                setDeviceAgent(request);
                setSettingsTarget("agents");
              }}
              onOpenSettings={(section = "general") => {
                closeCompactSidebar();
                setSettingsTarget(section);
              }}
              visible={active && sidebarOpen}
              onSelect={(threadId) => {
                if (reconnecting) {
                  setNotice({ message: "Wait for Desktop to reconnect before opening a chat." });
                  return;
                }
                closeCompactSidebar();
                if (workspaceCommand.current || workspacePickerActive.current) return;
                projects.clear();
                void openThread(threadId);
              }}
              onCreate={startNewTask}
              onCreateInSection={place => startNewTask(undefined, id => place(id, "local"))}
              onAddWorkspace={
                sdkReady && !workspaceBusy && !workspacePickerOpen ? () => setProjectSourcesOpen("new-project") : undefined
              }
              onRenameSession={renameThread}
              threadMutationUnavailableReason={threadMutationUnavailableReason}
              onPin={(threadId, source) => organizeThread(threadId, "pinThread", source)}
              onUnpin={(threadId, source) => organizeThread(threadId, "unpinThread", source)}
              onArchive={(id) => organizeThread(id, "archiveThread")}
              onActivityReview={setThreadActivityReview}
              onUnarchive={(id) => organizeThread(id, "unarchiveThread").catch(() => {})}
              onClose={() => setSidebarOpen(false)}
            />
          }
          topBar={
            <WorkspaceTopBar
              title={pendingChat?.title ?? selectedThread?.title ?? "New thread"}
              threadActions={active && !pendingAction && selectedThread ? {
                id: selectedThread.id, platform: "desktop", pinned: Boolean(selectedThread.pinnedAt),
                unavailable: threadMutationUnavailableReason(selectedThread.id),
                rename: title => renameThread(selectedThread.id, title),
                togglePin: selectedThread.archivedAt ? undefined : () => organizeThread(selectedThread.id, selectedThread.pinnedAt ? "unpinThread" : "pinThread"),
                archive: selectedThread.archivedAt ? undefined : () => organizeThread(selectedThread.id, "archiveThread"),
              } : undefined}
              projectName={pendingProject?.displayName ?? (!projectless && !projects.intent ? workspace?.displayName ?? null : null)}
              actions={<>
                {environmentSummary(() => {
                  setRightPanelOpen(true);
                  setChangesRequestId((id) => id + 1);
                })}
                {!rightPanelOpen && !projects.intent ? (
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
                visible={rightPanelOpen && !projects.intent}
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
                            comparisonRef={comparison?.key === reviewSourceKey ? comparison.ref : undefined}
                            setComparisonRef={ref => setComparison({ key: reviewSourceKey, ref })}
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
          rightPanelVisible={rightPanelOpen && !projects.intent}
          rightPanelWidth={rightPanelWidth}
          rightPanelLabel="Right sidebar"
        >
          <WorkspaceSummaryLayout>
          {workspace?.readiness === "ready" &&
          selectedThread &&
          appServerClient &&
          sdkReady ? (
            <CloudAgentProvider client={localChatIdentity ? cloudClient : null} workspaceId={cloudWorkspace}
              localDraft={localChatIdentity && cloudProject ? { identity: localChatIdentity, project: cloudProject.label } : undefined}>
            <DesktopThreadDraftContext.Provider value={threadDraft.scope} key={threadDraft.owner}>
            <DesktopConversation
              threads={sidebarThreads}
              active={active}
              onPlacementChange={onPlacementChange}
              key={`${workspace.workspaceId}:${workspace.grantedAt}:${workspace.readiness}`}
              client={appServerClient}
              thread={selectedThread}
              environmentId={initialization?.environmentId ?? null}
              draftHandoff={drafts.handoffFor(selectedThread) ?? savedDrafts.current.get(draftScope)}
              worktreeLaunch={delegation.links && !delegation.failed ? worktreeLaunch : undefined}
              delegation={{
                recoveredTask: delegation.pendingTasks.get(draftScope),
                links: delegation.links, failed: delegation.failed, threads: sidebarThreads,
                open: (id, draft) => {
                  if (renderedThreadScope !== threadScope.current || workspaceCommand.current || workspacePickerActive.current) return;
                  rememberDraft(draftScope, selectedThread, draft);
                  void openThread(id);
                },
                delegate: worktreeLaunch ? (task, readDraft) => {
                  void worktreeLaunch.create({ parent: selectedThread, task, readDraft });
                } : undefined,
              }}
              browserDraft={browserDrafts.draft}
              imageDraft={imageDraft}
              providerReady={sdkReady}
              workspaceGrantAt={workspace.grantedAt}
              fileAvailability={workspaceAvailability.files ? { available: true } : { available: false, reason: "Workspace file suggestions are unavailable in this environment." }}
              projectName={workspace.displayName}
              localMachine={localMachine}
              projectChangeUnavailableReason={projectChangeUnavailableReason}
              projectChoices={projectChoices}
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
                previewComparison?.admit(admission);
                // The first accepted turn can precede the updated thread listing.
                setConfirmedSummaryKey(reviewSourceKey);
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
            </DesktopThreadDraftContext.Provider>
            </CloudAgentProvider>
          ) : (
            <DesktopWorkspaceBootstrapHero
              showProjectChip={false}
              workspace={projectless ? null : workspace}
              pendingProjectName={pendingProject?.displayName}
              state={workspaceBootstrapState}
              threadLoadState={threadLoadState}
              onChoose={projects.intent ? () => void chooseWorkspace(true) : openComposerProjectPicker}
              onRetryRetainedSelection={retryRetainedSelection}
              canRetry={canRetry}
            >
              <DesktopComposer
                workspaceBar={
                  <DesktopComposerWorkspaceBar
                    localMachine={localMachine}
                    active={active}
                    onPlacementChange={onPlacementChange}
                    scopeKey={`unbound:${workspace?.workspaceId ?? "none"}:${workspace?.grantedAt ?? "none"}:${projects.intent?.workspaceId ?? "none"}`}
                    projectName={projectless ? "No project" : !projects.intent ? workspace?.displayName : undefined}
                    choices={projectChoices}
                    onChooseProject={openComposerProjectPicker}
                    disabledReason={projectChangeUnavailableReason}
                  />
                }
                client={appServerClient}
                isHidden={!active}
                viewActive={active}
                workspaceId={!projectless && !projects.intent && workspace?.readiness === "ready" ? workspace.workspaceId : null}
                grantedAt={!projectless && !projects.intent && workspace?.readiness === "ready" ? workspace.grantedAt : null}
                threadId={null}
                providerReady={sdkReady}
                unboundDraft={drafts.unbound}
                imageDraft={imageDraft}
                browserDraft={browserDrafts.draft}
                fileAvailability={{ available: false, reason: "Restore project access to browse files." }}
                busy={false}
                layout="hero"
                submissionUnavailableReason={projectless ? "Choose a project to send your draft." : workspace?.readiness === "ready"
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
        </SubagentWorkspace>
        </DesktopSavedReads>
        </PreviewComparison.Provider>
      </ClientShell>
      {canBrowseWorktrees && worktreePickerScope === renderedThreadScope && workspace && appServerClient ? (
        <DesktopLinkedWorktreePicker
          key={`${workspace.workspaceId}:${workspace.grantedAt}`}
          client={appServerClient}
          workspace={workspace}
          onClose={() => setWorktreePickerScope(null)}
          onCreate={() => {
            setWorktreePickerScope(null);
            if (worktreePickerScope === threadScope.current) void chooseWorkspace(false, {
              mode: "managed-worktree", workspaceId: workspace.workspaceId, grantedAt: workspace.grantedAt,
            });
          }}
          onChooseFolder={() => {
            setWorktreePickerScope(null);
            if (worktreePickerScope === threadScope.current) void chooseWorkspace();
          }}
          onSelect={(workspaceId) => {
            setWorktreePickerScope(null);
            if (worktreePickerScope === threadScope.current)
              void changeWorkspace({ kind: "retained", workspaceId });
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
      {active && sdkReady && projectSourcesOpen && (
        <DesktopProjectSources initialPage={projectSourcesOpen}
          onClose={() => setProjectSourcesOpen(false)}
          onOpenFolder={openLocalFolder}
          onNewProject={name => void chooseWorkspace(false, { mode: "new-project", name })}
          onCloneUrl={url => void chooseWorkspace(false, { mode: "clone-url", url })}
          onOpenGitHub={() => navigation.open("cloud", { kind: "picker" })}
        />
      )}
      {settingsTarget !== undefined && <Suspense fallback={null}>
        <DesktopSettingsDialog
          cloudProject={environments && { ...environments.project, onSaved: () => cloud.sessions.reload() }}
          localModels={pickerHarnesses}
          deviceAgent={settingsTarget === "agents" ? deviceAgent : undefined}
          onChooseRepository={() => navigation.open("cloud", { kind: "picker" })}
          localAgents={active && sdkReady && workspace?.readiness === "ready" ? {
            project: workspace.displayName,
            open: launchAgent,
          } : undefined}
          open={active && settingsTarget !== null}
          onBrowseWorktrees={canBrowseWorktrees && workspace && !projectChangeUnavailableReason && !projects.currentIntent.current
            ? () => {
              if (!workspaceCommand.current && !workspacePickerActive.current && !projects.currentIntent.current &&
                threadScope.current === renderedThreadScope) setWorktreePickerScope(renderedThreadScope);
            } : undefined}
          onOpenCloud={onPlacementChange ? () => {
            setSettingsTarget(null);
            setDeviceAgent(undefined);
            setProviderRevision(value => value + 1);
            onPlacementChange("cloud");
          } : undefined}
          initialSection={settingsTarget ?? "general"}
          onChooseWorkspace={sdkReady ? () => void chooseWorkspace() : undefined}
          onUnarchiveThread={(id) => organizeThread(id, "unarchiveThread")}
          onClose={() => {
            setSettingsTarget(null);
            setDeviceAgent(undefined);
            setProviderRevision((value) => value + 1);
          }}
          client={appServerClient}
          ready={sdkReady}
          harnessScope={harnessScope}
          build={build}
        />
      </Suspense>}
    </>
  );
}
