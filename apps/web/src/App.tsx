import { McpProvider } from "./components/mcp/McpProvider";
import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from "react";
import {
  ClientShell,
  CloudAgentProvider,
  ClientShellLoading,
  ChatErrorNotice,
  WorkspaceFrame,
  getInitialRightSidebarWidth as getInitialSharedRightSidebarWidth,
  type AppServerEnvironmentSnapshot,
} from "@legioncode/client-ui";
import { motion, AnimatePresence } from "framer-motion";
import { useSessionManager } from "./hooks/useSessionManager";
import { useSessionPullRequests } from "./hooks/useSessionPullRequests";
import type { SavedChatSourcesProjection } from "./lib/saved-chat-sources";
import { AgentSidebar } from "./components/layout/AgentSidebar";
import { Workspace } from "./components/layout/Workspace";
import {
  SessionConversationSurface,
  type SessionSummaryContext,
} from "./components/layout/SessionConversationSurface";
import { TabType } from "./components/layout/workspace/useWorkspaceState";
import { AgentSetup } from "./components/agent/AgentSetup";
import {
  copySetupDraft,
  type AgentSetupDraft,
  type AgentSetupDraftReader,
} from "./components/agent/setupDraft";
import { TopNavBar } from "./components/layout/TopNavBar";
import { AuthProvider, useAuth } from "./contexts/AuthContext";
import {
  GitHubContextProvider,
  useGitHub,
} from "./components/github/GitHubContextProvider";
import { RepositoryPickerModal } from "./components/github/RepositoryPickerModal";
import type { Repository } from "./services/GitHubService";
import * as WorkspaceSelection from "./services/api/workspaceSelection";
import { Resizer } from "./components/ui/Resizer";
import { RunContextProvider } from "./hooks/useRunContext";
import { useProviderStore } from "./hooks/useProviderStore";
import { useSessionProductMode } from "./components/agent/hooks/useSessionProductMode";
import { ProviderStore } from "./services/provider/ProviderStore";
import {
  isSessionContextPending,
  resolveShellStartupState,
} from "./lib/startup-shell-state";
import { doesSessionContextMatchRepository } from "./lib/repository-context-match";
import { resolveTaskRepositoryFullName } from "./lib/session-github-context";
import { useSetupPreferenceScope } from "./hooks/useSetupPreferenceScope";
import { SettingsDialog } from "./components/settings/SettingsDialog";
import { Welcome, CloudPending, AccountProvider, PendingMenu } from "@legioncode/client-ui";
import { beginSignIn, chooseGitHubAccount, removeConnection, initiateGitHubReauthorization } from "./services/GitHubService";
import {
  subscribeToOpenSettingsDialog,
  type SettingsSection,
} from "./lib/settings-dialog-events";
import { WorkspaceScopeIdSchema, type AppServerClient, type HookSettingsAuditReadModel } from "@legioncode/sdk";
import { createHostedAppServerClient } from "./services/api/appServerClient";
import { useSessionWorkspaceContext } from "./hooks/useSessionWorkspaceContext";
import { useOwnedWorkspaceSelection } from "./hooks/useOwnedWorkspaceSelection";
import { saveSessionBranchPreference } from "./lib/session-branch-preference";
import {
  createInitialPromptSubmissionId,
  type InitialPromptSubmission,
  type InitialPromptSubmissionId,
  type InitialPromptSubmissionStatus,
} from "./lib/initial-prompt-submission";
import { useWorkspaceViewport } from "./hooks/useWorkspaceViewport";
import {
  retireSessionSubmissionAttempts,
  retireSubmissionIntent,
} from "@legioncode/sdk";
import { isSessionPersistenceReady } from "./lib/session-persistence";

const DEFAULT_LEFT_SIDEBAR_WIDTH = 320;

const HOSTED_ENVIRONMENT: AppServerEnvironmentSnapshot = {
  kind: "hosted",
  status: "starting",
  protocolVersion: null,
  serverVersion: null,
  capabilities: [],
  unavailableCapabilities: [],
  reason: "Checking hosted App Server",
};

function getInitialRightSidebarWidth(): number {
  return getInitialSharedRightSidebarWidth(window.innerWidth);
}

/**
 * Main App Component
 * Wraps everything in AuthProvider and GitHubContextProvider
 */
function RedirectToAgents({ target }: { target: string }) {
  useEffect(() => {
    window.location.replace(target);
  }, [target]);

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-black text-sm text-zinc-500">
      Opening LegionCode agents...
    </div>
  );
}

const LEGACY_APP_ALIASES = new Set(["/app", "/web-agents"]);

function isLegacyAppAlias(pathname: string): boolean {
  const normalized = pathname.trim().replace(/\/+$/, "") || "/";
  return LEGACY_APP_ALIASES.has(normalized);
}

function App() {
  const { pathname, search, hash } = window.location;

  if (isLegacyAppAlias(pathname)) {
    return <RedirectToAgents target={`/agents${search}${hash}`} />;
  }

  return (
    <AuthProvider>
      <AccountGate />
    </AuthProvider>
  );
}

/**
 * App Content - Contains the main application logic
 * Separated to allow useAuth hook access within AuthProvider
 */
function AccountGate() {
  const { user, isLoading, sessionCheckError, refreshSession, logout, deleteAccount } = useAuth();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(() => new URLSearchParams(window.location.search).get("accountError"));
  function dismissError() {
    setFailure(null);
    const url = new URL(location.href);
    url.searchParams.delete("accountError");
    window.history.replaceState(history.state, "", url);
  }
  useEffect(() => {
    const reset = () => setBusy(false);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  const message = failure === "cancelled" ? "Sign-in was cancelled." :
    failure === "github-mismatch" ? "Choose the GitHub account linked to your LegionCode sign-in." :
    failure === "repository-denied" ? "GitHub repository access was cancelled." :
    failure === "repository-failed" ? "Couldn’t connect your GitHub repositories. Try again from Settings → Git." :
    failure === "conflict" ? "That login belongs to another account. Use your original sign-in or contact support." :
    failure ? "Sign-in could not be completed. Please try again." : null;
  if (isLoading) return <ClientShellLoading label="Checking account" />;
  if (!user || sessionCheckError) return <Welcome busy={busy} error={sessionCheckError
    ? "Connect to the internet to verify your account." : message}
    retry={() => { dismissError(); void refreshSession(); }}
    login={provider => { setBusy(true); beginSignIn(provider); }} />;
  return <AccountProvider key={user.id} actions={{
    user, refresh: refreshSession, logout, deleteAccount,
    link: provider => beginSignIn(provider, "link"),
    remove: async method => { await removeConnection(user.id, method); await refreshSession(); },
    connectGit: initiateGitHubReauthorization,
    cloudClient: () => createHostedAppServerClient(),
  }}>
    {message && <div className="lc-account-alert" role="alert">
      {message}
      {failure === "github-mismatch" && <button onClick={chooseGitHubAccount}>Switch GitHub account</button>}
      <button onClick={dismissError}>Dismiss</button>
    </div>}
    {user.cloudAccess ? <GitHubContextProvider><AppContent /></GitHubContextProvider>
      : <CloudPending waitlistUrl={user.waitlistUrl} refresh={() => void refreshSession()}><PendingMenu /></CloudPending>}
  </AccountProvider>;
}

function AppContent() {
  const {
    isAuthenticated,
    isLoading,
    hasVerifiedSession,
    sessionCheckError,
    login,
    user,
  } = useAuth();
  const verifiedUserId = isAuthenticated && hasVerifiedSession && !isLoading && !sessionCheckError
    ? user?.id
    : undefined;
  const hostedContext = useMemo(() => verifiedUserId
    ? { userId: verifiedUserId, client: createHostedAppServerClient() }
    : null, [verifiedUserId]);
  const currentHostedContext = useRef(hostedContext);
  const [hostedInitialization, setHostedInitialization] = useState<{
    context: NonNullable<typeof hostedContext>;
    handshake: Awaited<ReturnType<AppServerClient["initialize"]>> | null;
  } | null>(null);
  useLayoutEffect(() => {
    currentHostedContext.current = hostedContext;
    return () => { currentHostedContext.current = null; };
  }, [hostedContext]);
  useEffect(() => {
    if (!hostedContext) return;
    let current = true;
    const isCurrent = () => current && currentHostedContext.current === hostedContext;
    void hostedContext.client.initialize().then((handshake) => {
      if (!isCurrent()) return;
      setHostedInitialization({ context: hostedContext,
        handshake: handshake.environment === "hosted" ? handshake : null });
    }).catch(() => {
      if (isCurrent()) setHostedInitialization({ context: hostedContext, handshake: null });
    });
    return () => { current = false; };
  }, [hostedContext]);
  const initialized = hostedContext && hostedInitialization?.context === hostedContext
    ? hostedInitialization : null;
  const handshake = initialized?.handshake;
  const environment: AppServerEnvironmentSnapshot = handshake ? {
    kind: handshake.environment,
    status: "ready",
    protocolVersion: handshake.protocolVersion,
    serverVersion: handshake.server.version,
    capabilities: handshake.capabilities,
    unavailableCapabilities: handshake.unavailableCapabilities,
    reason: null,
  } : initialized ? {
    ...HOSTED_ENVIRONMENT,
    status: "degraded",
    reason: "Hosted App Server status is unavailable",
  } : HOSTED_ENVIRONMENT;
  const {
    sessions,
    activeSessionId,
    sessionHydrationStatus,
    setActiveSessionId,
    createSession,
    retrySessionPersistence,
    renameSession,
    refreshSessionProjection,
    pinSession,
    unpinSession,
    archiveSession,
    unarchiveSession,
    acknowledgeSession,
    setSessionMode,
    recordSessionRun,
    applyCanonicalSessionStatus,
    applySessionWorkspaceProjection,
    repositories,
    repositoryFolderPreferences,
    removeRepository,
    renameRepository,
  } = useSessionManager({
    hydrateFromServer: isAuthenticated && !isLoading,
  });
  const activeSession = sessions.find((s) => s.id === activeSessionId) || null;
  const hiddenRepositoryIds = new Set(
    repositoryFolderPreferences.hiddenRepositoryIds,
  );
  const visibleRepositories = repositories.filter(
    (repository) => !hiddenRepositoryIds.has(repository),
  );
  const activeSummaryKey = activeSessionId
    ? `${user?.id ?? "anonymous-account"}\0${activeSessionId}`
    : null;
  const [summarySnapshot, setSummarySnapshot] = useState<{
    key: string;
    context: SessionSummaryContext;
  } | null>(null);
  const handleSummaryContextChange = useCallback(
    (context: SessionSummaryContext) => {
      if (!activeSummaryKey) return;
      const key = activeSummaryKey;
      setSummarySnapshot((current) =>
        current?.key === key && current.context.savedSources === context.savedSources &&
        current.context.hasConversationActivity === context.hasConversationActivity
          ? current
          : { key, context },
      );
    },
    [activeSummaryKey],
  );
  const activeSummaryContext = summarySnapshot?.key === activeSummaryKey
    ? summarySnapshot.context : null;
  const activeSavedSources: SavedChatSourcesProjection =
    activeSummaryContext?.savedSources ?? { images: [], status: "loading", error: null };
  const [visibleSessionIds, setVisibleSessionIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const requestedPullRequestSessionIds = useMemo(() => {
    const requested = new Set(visibleSessionIds);
    if (activeSessionId) requested.add(activeSessionId);
    return requested;
  }, [activeSessionId, visibleSessionIds]);
  const { pullRequestsBySessionId, prioritizeSession } = useSessionPullRequests(
    sessions,
    requestedPullRequestSessionIds,
    user?.id ?? null,
  );
  const handleVisibleSessionChange = useCallback(
    (selectionId: string, visible: boolean) => {
      setVisibleSessionIds((current) => {
        if (current.has(selectionId) === visible) return current;
        const next = new Set(current);
        if (visible) next.add(selectionId);
        else next.delete(selectionId);
        return next;
      });
    },
    [],
  );
  const handlePreviewSessionChange = useCallback(
    (selectionId: string | null) => {
      prioritizeSession(selectionId ?? activeSessionId, selectionId !== null);
    },
    [activeSessionId, prioritizeSession],
  );
  const { repo, branch, switchBranch, setContext, clearContext } = useGitHub();
  const activeSessionIdRef = useRef(activeSessionId);
  const repoFullNameRef = useRef(repo?.full_name ?? null);
  useEffect(() => {
    activeSessionIdRef.current = activeSessionId;
    repoFullNameRef.current = repo?.full_name ?? null;
  }, [activeSessionId, repo?.full_name]);
  const hasRepositoryAccess = user?.githubScopes?.some(scope => scope === "repo" || scope === "public_repo");
  const [showRepoPicker, setShowRepoPicker] = useState(() =>
    Boolean(hasRepositoryAccess) && new URLSearchParams(location.search).get("repositoryAccess") === "connected",
  );
  useEffect(() => {
    const url = new URL(location.href);
    if (url.searchParams.has("repositoryAccess")) {
      url.searchParams.delete("repositoryAccess");
      history.replaceState(history.state, "", url);
    }
  }, []);
  const [setupDrafts, setSetupDrafts] = useState<
    Record<string, AgentSetupDraft>
  >({});
  const projectPickerDraftRef = useRef<AgentSetupDraft | undefined>(undefined);
  const setupDraftReaderRef = useRef<AgentSetupDraftReader | null>(null);
  const [isGitReviewOpen, setIsGitReviewOpen] = useState(false);
  const [gitReviewSessionId, setGitReviewSessionId] = useState<string | null>(
    null,
  );
  const [reviewSidebarFocusRequest, setReviewSidebarFocusRequest] = useState(0);
  const [summaryActionRequest, setSummaryActionRequest] = useState<{
    id: number;
    action: "changes" | "commit" | "sources";
  } | null>(null);
  const [activeTab, setActiveTab] = useState<TabType>(() => {
    try {
      const stored = localStorage.getItem("legioncode_active_tab");
      if (stored === "review" || stored === "changes" || stored === "files") {
        return stored as TabType;
      }
    } catch (error) {
      console.warn("[App] Failed to read active tab state:", error);
    }
    return "files";
  });
  const [isSettingsDialogOpen, setIsSettingsDialogOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] =
    useState<SettingsSection>("general");
  const [hookSettingsContext, setHookSettingsContext] = useState<{
    sessionId: string;
    workspaceId: string;
    audits: readonly HookSettingsAuditReadModel[];
  } | null>(null);
  const handleHookSettingsContextChange = useCallback(
    (context: {
      workspaceId: string;
      audits: readonly HookSettingsAuditReadModel[];
    }) => {
      if (!activeSessionId) return;
      setHookSettingsContext({
        sessionId: activeSessionId,
        ...context,
      });
    },
    [activeSessionId],
  );
  const {
    context: sessionWorkspaceContext,
    isLoading: isWorkspaceContextRepairing,
    isResolved: isWorkspaceContextResolved,
    setContext: setSessionWorkspaceContext,
  } = useSessionWorkspaceContext({
    authenticated: isAuthenticated,
    sessionId: activeSession?.id ?? null,
    persistenceReady: Boolean(
      activeSession &&
        isSessionPersistenceReady(activeSession.persistenceStatus),
    ),
    applySessionWorkspaceProjection,
  });

  const openSettingsDialog = useCallback(
    (section: SettingsSection = "general") => {
      setSettingsInitialSection(section);
      setIsSettingsDialogOpen(true);
    },
    [setSettingsInitialSection, setIsSettingsDialogOpen],
  );


  const providerScopeSession = activeSession ?? sessions[0] ?? null;
  const providerScopeRunId =
    providerScopeSession?.activeRunId ??
    providerScopeSession?.latestRunId ??
    undefined;
  const authenticatedUserId = user?.id;
  const {
    selection: ownedWorkspaceSelection,
    isResolved: workspaceSelectionIsResolved,
    isLoading: workspaceSelectionIsLoading,
    error: workspaceSelectionError,
    recordSelection: recordOwnedWorkspaceSelection,
    retry: retryOwnedWorkspaceSelection,
  } = useOwnedWorkspaceSelection(isAuthenticated ? authenticatedUserId : undefined);
  const harnessWorkspace = WorkspaceScopeIdSchema.safeParse(ownedWorkspaceSelection?.workspaceId);
  const harnessScope = verifiedUserId && hostedContext && handshake?.environmentId &&
    workspaceSelectionIsResolved && !workspaceSelectionIsLoading && !workspaceSelectionError && harnessWorkspace.success
    ? { workspaceId: harnessWorkspace.data, environmentId: handshake.environmentId }
    : null;

  const providerScopeWorkspaceId = providerScopeSession
    ? providerScopeSession.id === activeSession?.id &&
      sessionWorkspaceContext?.sessionId === providerScopeSession.id
      ? sessionWorkspaceContext.workspaceStatus === "active"
        ? sessionWorkspaceContext.workspaceId
        : null
      : providerScopeSession.workspaceId
    : workspaceSelectionIsResolved
      ? (ownedWorkspaceSelection?.workspaceId ?? null)
      : undefined;
  // Agent setup and handoffs must agree on the selected workspace, even while a session is changing.
  const settingsScope = harnessScope?.workspaceId === providerScopeWorkspaceId ? harnessScope : null;
  // Keep a valid editor mounted while its acknowledged save refreshes the project list.
  const settingsProject = hostedContext && handshake?.environmentId && workspaceSelectionIsResolved &&
    !workspaceSelectionError && harnessWorkspace.success && harnessWorkspace.data === providerScopeWorkspaceId
    ? { client: hostedContext.client, workspaceId: harnessWorkspace.data,
        scopeKey: JSON.stringify([hostedContext.userId, handshake.environmentId]), onSaved: retryOwnedWorkspaceSelection }
    : undefined;
  const setupSession = useSetupPreferenceScope(
    isAuthenticated ? authenticatedUserId : undefined,
    providerScopeWorkspaceId,
    sessions.length,
  );
  const {
    productMode: setupProductMode,
    setProductMode: setSetupProductMode,
  } = useSessionProductMode(setupSession?.id);
  const { credentials } = useProviderStore(
    isAuthenticated ? providerScopeRunId : undefined,
    isAuthenticated
      ? (providerScopeSession?.id ?? setupSession?.id)
      : undefined,
    isAuthenticated ? providerScopeWorkspaceId : undefined,
  );


  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const { isCompact, isMobile } = useWorkspaceViewport();
  const [isRightSidebarOpen, setIsRightSidebarOpen] = useState(() => {
    return localStorage.getItem("legioncode_right_sidebar_open") === "true";
  });
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_LEFT_SIDEBAR_WIDTH);
  const [rightSidebarWidth, setRightSidebarWidth] = useState(
    getInitialRightSidebarWidth,
  );
  const [initialPromptSubmissions, setInitialPromptSubmissions] = useState<
    Record<string, InitialPromptSubmission>
  >({});
  const initialPromptSubmissionsRef = useRef(initialPromptSubmissions);
  const updateInitialPromptSubmissions = useCallback(
    (
      update: (
        current: Record<string, InitialPromptSubmission>,
      ) => Record<string, InitialPromptSubmission>,
    ) => {
      const next = update(initialPromptSubmissionsRef.current);
      initialPromptSubmissionsRef.current = next;
      setInitialPromptSubmissions(next);
    },
    [],
  );
  const claimInitialPrompt = useCallback(
    (sessionId: string, id: InitialPromptSubmissionId): boolean => {
      const current = initialPromptSubmissionsRef.current[sessionId];
      if (current?.id !== id || current.status !== "queued") {
        return false;
      }
      updateInitialPromptSubmissions((submissions) => ({
        ...submissions,
        [sessionId]: { ...current, status: "submitting" },
      }));
      return true;
    },
    [updateInitialPromptSubmissions],
  );
  const updateInitialPromptStatus = useCallback(
    (
      sessionId: string,
      id: InitialPromptSubmissionId,
      status: InitialPromptSubmissionStatus,
    ) => {
      const current = initialPromptSubmissionsRef.current[sessionId];
      if (current?.id !== id || current.status !== "submitting") return;
      updateInitialPromptSubmissions((submissions) => ({
        ...submissions,
        [sessionId]: { ...current, status },
      }));
    },
    [updateInitialPromptSubmissions],
  );
  const settleInitialPrompt = useCallback(
    (sessionId: string, id: InitialPromptSubmissionId) => {
      const current = initialPromptSubmissionsRef.current[sessionId];
      if (current?.id !== id) return;
      retireSubmissionIntent(sessionId, `client_msg_${id}`);
      updateInitialPromptSubmissions((submissions) => {
        const next = { ...submissions };
        delete next[sessionId];
        return next;
      });
    },
    [updateInitialPromptSubmissions],
  );
  const retryInitialPrompt = useCallback(
    (sessionId: string, id: InitialPromptSubmissionId) => {
      const current = initialPromptSubmissionsRef.current[sessionId];
      if (current?.id !== id || current.status !== "failed") return;
      updateInitialPromptSubmissions((submissions) => ({
        ...submissions,
        [sessionId]: { ...current, status: "queued" },
      }));
    },
    [updateInitialPromptSubmissions],
  );
  const retireSessionInitialPrompt = useCallback(
    (sessionId: string) => {
      retireSessionSubmissionAttempts(sessionId);
      const current = initialPromptSubmissionsRef.current[sessionId];
      if (current) settleInitialPrompt(sessionId, current.id);
    },
    [settleInitialPrompt],
  );

  useEffect(() => {
    localStorage.setItem(
      "legioncode_right_sidebar_open",
      String(isRightSidebarOpen),
    );
  }, [isRightSidebarOpen]);

  useEffect(() => {
    if (!isCompact) return;
    const frame = requestAnimationFrame(() => {
      setIsSidebarOpen(false);
      setIsRightSidebarOpen(false);
    });
    return () => cancelAnimationFrame(frame);
  }, [isCompact]);

  useEffect(() => {
    localStorage.setItem("legioncode_active_tab", activeTab);
  }, [activeTab]);

  const hasProviderConnection = isAuthenticated && credentials.length > 0;
  const hasRealSession = sessions.length > 0;
  const hasRepoContext =
    Boolean(repo?.full_name) ||
    sessions.some((session) => (session.repository?.trim() ?? "").length > 0);
  const hasMatchingActiveWorkspaceContext = Boolean(
    repo?.full_name &&
    activeSession &&
    sessionWorkspaceContext?.sessionId === activeSession.id &&
    sessionWorkspaceContext.workspaceId &&
    sessionWorkspaceContext.workspaceStatus === "active" &&
    doesSessionContextMatchRepository(activeSession.repository, {
      fullName: repo.full_name,
      repoName: repo.name,
    }),
  );
  const shellStartupState = useMemo(
    () =>
      resolveShellStartupState({
        isAuthenticated,
        hasProviderConnection,
        hasRepoContext,
        hasRealSession,
      }),
    [
      hasProviderConnection,
      hasRealSession,
      hasRepoContext,
      isAuthenticated,
    ],
  );
  const showShellSetupSurface =
    isAuthenticated &&
    !activeSession &&
    (shellStartupState === "shell_authenticated_setup" ||
      shellStartupState === "shell_authenticated_repo_missing");
  const isPreparingSetupShell = showShellSetupSurface && !hasRealSession && workspaceSelectionIsLoading;

  // Get active session name for the header
  const taskTitle = activeSession?.name;
  const threadTitle = activeSession?.name;

  const handleRenameSession = useCallback(
    async (sessionId: string, title: string): Promise<void> => {
      await renameSession(sessionId, title);
    },
    [renameSession],
  );

  const handlePinActiveSession = useCallback(async (): Promise<void> => {
    if (activeSessionId) {
      await pinSession(activeSessionId);
    }
  }, [activeSessionId, pinSession]);

  const handleUnpinActiveSession = useCallback(async (): Promise<void> => {
    if (activeSessionId) {
      await unpinSession(activeSessionId);
    }
  }, [activeSessionId, unpinSession]);

  const handleArchiveActiveSession = useCallback(async (): Promise<void> => {
    if (activeSessionId) {
      if (await archiveSession(activeSessionId)) {
        retireSessionInitialPrompt(activeSessionId);
      }
    }
  }, [activeSessionId, archiveSession, retireSessionInitialPrompt]);

  const handleOpenRepositoryPicker = (draft?: AgentSetupDraft) => {
    const currentDraft = draft ?? setupDraftReaderRef.current?.getDraft();
    projectPickerDraftRef.current = currentDraft
      ? copySetupDraft(currentDraft)
      : undefined;
    if (!isAuthenticated) {
      login();
      return;
    }

    if (!hasRepositoryAccess) {
      openSettingsDialog("git");
      return;
    }
    setShowRepoPicker(true);
  };

  useEffect(() => {
    return subscribeToOpenSettingsDialog((section) => {
      openSettingsDialog(section);
    });
  }, [openSettingsDialog]);

  const handleNewTask = async (
    repositoryName?: string,
    draft?: AgentSetupDraft,
  ) => {
    if (!isAuthenticated) {
      login();
      return;
    }

    setIsGitReviewOpen(false);
    setGitReviewSessionId(null);

    // Only an explicit project-scoped action chooses a repository.
    // Bare sidebar labels cannot load branches or bootstrap git safely.
    const targetRepo = repositoryName
      ? resolveTaskRepositoryFullName(repositoryName, repo)
      : null;

    if (targetRepo) {
      setShowRepoPicker(false);
      let workspaceId =
        sessionWorkspaceContext?.sessionId === activeSessionId &&
        sessionWorkspaceContext.workspaceStatus === "active" &&
        doesSessionContextMatchRepository(targetRepo, {
          fullName: sessionWorkspaceContext.repository?.fullName,
          repoName: sessionWorkspaceContext.repository?.name,
        })
          ? (sessionWorkspaceContext.workspaceId ?? undefined)
          : undefined;
      if (!workspaceId) {
        const workspaces = await WorkspaceSelection.listWorkspaces();
        const matches = workspaces.workspaces.filter(
          (item) =>
            item.workspace.status === "active" &&
            doesSessionContextMatchRepository(targetRepo, {
              fullName: item.repository.fullName,
              repoName: item.repository.name,
            }),
        );
        if (matches.length === 1) workspaceId = matches[0]!.workspace.id;
      }
      if (!workspaceId) {
        handleOpenRepositoryPicker(draft);
        return;
      }
      // Create the durable conversation before exposing setup/submit controls.
      const sessionName = `New Task`;
      try {
        const sessionId = await createSession(
          sessionName,
          targetRepo,
          undefined,
          workspaceId,
        );
        if (draft) {
          inheritComposerSelection(sessionId);
          setSetupDrafts((current) => ({
            ...current,
            [sessionId]: copySetupDraft(draft),
          }));
        }
      } catch (error) {
        console.warn("[session/create] Failed to persist session:", error);
        return;
      }
    } else {
      setShowRepoPicker(false);
      clearContext();
      try {
        await createSession("New chat", null);
      } catch (error) {
        console.warn("[session/create] Failed to persist session:", error);
      }
    }
  };

  const inheritComposerSelection = (sessionId: string) => {
    const sourceId = activeSession?.id ?? setupSession?.id;
    if (sourceId)
      ProviderStore.getInstance().copySessionSelection(sourceId, sessionId);
  };

  const handleChooseExistingProject = (
    repository: string,
    draft: AgentSetupDraft,
  ) => {
    handleNewTask(repository, draft);
  };

  const handleChooseNoProject = async (draft: AgentSetupDraft) => {
    if (activeSession?.repository === null) return;
    const sessionId = await createSession("New chat", null);
    setShowRepoPicker(false);
    clearContext();
    inheritComposerSelection(sessionId);
    setSetupDrafts((current) => ({
      ...current,
      [sessionId]: copySetupDraft(draft),
    }));
  };

  const handleExplicitBranchSelect = useCallback(
    async (nextBranch: string) => {
      if (!repo) return;
      const sessionId = activeSessionId;
      const fullName = repo.full_name;
      const selection = await WorkspaceSelection.selectWorkspace(
        repo,
        nextBranch,
      );
      recordOwnedWorkspaceSelection(selection);
      if (
        activeSessionIdRef.current !== sessionId ||
        repoFullNameRef.current !== fullName
      )
        return;
      switchBranch(nextBranch);
      if (sessionId)
        saveSessionBranchPreference(sessionId, fullName, nextBranch);
      setSessionWorkspaceContext((current) =>
        current?.sessionId === sessionId
          ? { ...current, selectedBranch: nextBranch }
          : current,
      );
    },
    [
      activeSessionId,
      repo,
      switchBranch,
      setSessionWorkspaceContext,
      recordOwnedWorkspaceSelection,
    ],
  );

  const environmentSummary = activeSession &&
    (activeSession.lastTerminalTurnId || activeSummaryContext?.hasConversationActivity)
    ? {
        repo:
          !isWorkspaceContextRepairing && hasMatchingActiveWorkspaceContext
            ? repo
            : null,
        branch:
          !isWorkspaceContextRepairing && hasMatchingActiveWorkspaceContext
            ? branch
            : "",
        pullRequestResult: user?.id
          ? pullRequestsBySessionId.get(activeSession.id)
          : { status: "unavailable" as const, sessionId: activeSession.id },
        savedSources: activeSavedSources,
        onOpen: () => prioritizeSession(activeSession.id, true),
        onOpenChanges: () => handleOpenReviewSidebar(),
        onOpenSources:
          isSessionPersistenceReady(activeSession.persistenceStatus) &&
          (activeSavedSources.images.length > 0 ||
            activeSavedSources.status !== "ready")
            ? () =>
                setSummaryActionRequest({
                  id: Date.now(),
                  action: "sources",
                })
            : undefined,
        ...(!isWorkspaceContextRepairing && hasMatchingActiveWorkspaceContext
          ? {
              onBranchChange: (nextBranch: string) => {
                void handleExplicitBranchSelect(nextBranch);
              },
            }
          : {}),
      }
    : undefined;

  const focusReviewSidebar = () => {
    setReviewSidebarFocusRequest((previous) => previous + 1);
  };

  const handleOpenReviewSidebar = () => {
    setIsGitReviewOpen(false);
    setGitReviewSessionId(null);
    setIsRightSidebarOpen(true);
    focusReviewSidebar();
    setSummaryActionRequest({ id: Date.now(), action: "changes" });
  };

  const handleToggleRightSidebar = () => {
    setIsRightSidebarOpen((previous) => !previous);
  };

  const handleSelectSession = (sessionId: string) => {
    if (sessionId !== activeSessionId) {
      setIsGitReviewOpen(false);
      setGitReviewSessionId(null);
    }
    setActiveSessionId(sessionId);
    void acknowledgeSession(sessionId);
    if (isCompact) setIsSidebarOpen(false);
  };

  /**
   * Handle repository selection from RepoPicker
   * Creates a session immediately for the selected repository
   */
  const handleRepoSelect = async (
    selectedRepo: Repository,
    selectedBranch: string,
  ): Promise<void> => {
    let selection: WorkspaceSelection.WorkspaceSelection;
    try {
      selection = await WorkspaceSelection.selectWorkspace(
        selectedRepo,
        selectedBranch,
      );
      recordOwnedWorkspaceSelection(selection);
    } catch (error) {
      console.error("[workspace/select] Failed to persist selection:", error);
      window.dispatchEvent(
        new CustomEvent("legioncode:workspace-selection-persist-failed", {
          detail: {
            repository: selectedRepo.full_name,
            branch: selectedBranch,
          },
        }),
      );
      throw error;
    }

    setIsGitReviewOpen(false);
    setGitReviewSessionId(null);

    // Publish setup only after the owned conversation exists.
    const sessionName = `New Task`;
    const sessionId = await createSession(
      sessionName,
      selectedRepo.full_name,
      undefined,
      selection.workspaceId,
    );
    setContext(selectedRepo, selectedBranch);
    setShowRepoPicker(false);
    saveSessionBranchPreference(
      sessionId,
      selectedRepo.full_name,
      selectedBranch,
    );
    if (projectPickerDraftRef.current) {
      inheritComposerSelection(sessionId);
      const draft = projectPickerDraftRef.current;
      setSetupDrafts((current) => ({ ...current, [sessionId]: draft }));
      projectPickerDraftRef.current = undefined;
    }
  };

  const isSessionContextLoading = isSessionContextPending({
    isAuthenticated,
    isAuthLoading: isLoading,
    sessionHydrationStatus,
  });
  const isShellContextLoading = isLoading || isSessionContextLoading;

  // Show loading state while auth, session, or workspace context is settling.
  if (isShellContextLoading) {
    return <ClientShellLoading label="Checking session" />;
  }

  return (
    <McpProvider account={verifiedUserId}>
    <CloudAgentProvider
      sessionId={activeSessionId}
      client={settingsScope ? hostedContext?.client ?? null : null}
      workspaceId={settingsScope?.workspaceId}
    >
    <ClientShell
      environment={environment.status === "ready" ? undefined : environment}
    >
      <WorkspaceFrame
        sidebar={
          <div className="flex h-full">
            <AgentSidebar
              sessions={sessions}
              visible={isSidebarOpen}
              repositories={repositories}
              repositoryLabels={repositoryFolderPreferences.labels}
              hiddenRepositoryIds={repositoryFolderPreferences.hiddenRepositoryIds}
              activeSessionId={activeSessionId}
              hydrationStatus={sessionHydrationStatus}
              onSelect={handleSelectSession}
              onCreate={handleNewTask}
              onPin={pinSession}
              onUnpin={unpinSession}
              onArchive={async (sessionId) => {
                if (await archiveSession(sessionId)) {
                  retireSessionInitialPrompt(sessionId);
                }
              }}
              onUnarchive={unarchiveSession}
              onRenameSession={handleRenameSession}
              onRemoveRepository={removeRepository}
              onRenameRepository={renameRepository}
              pullRequestsBySessionId={pullRequestsBySessionId}
              onVisibleSelectionChange={handleVisibleSessionChange}
              onPreviewSelectionChange={handlePreviewSessionChange}
              onClose={() => {
                setIsSidebarOpen(false);
              }}
              onAddRepository={() => {
                if (isCompact) setIsSidebarOpen(false);
                handleOpenRepositoryPicker();
              }}
              onOpenSettings={(section = "general") => {
                if (isCompact) setIsSidebarOpen(false);
                openSettingsDialog(section);
              }}
              width={isCompact ? Math.min(sidebarWidth, 360) : sidebarWidth}
            />
            {!isCompact ? (
              <Resizer
                side="left"
                onResize={(delta) =>
                  setSidebarWidth((prev) =>
                    Math.max(160, Math.min(520, prev + delta)),
                  )
                }
              />
            ) : null}
          </div>
        }
        topBar={
          <>
            {!providerScopeSession && workspaceSelectionError ? (
              <div className="border-b border-amber-500/20 bg-amber-500/10 px-4 py-2">
                <ChatErrorNotice
                  message="Workspace setup could not be loaded."
                  remediation="Retry the workspace selection read to continue provider setup."
                  technicalDetails={workspaceSelectionError}
                  actionLabel="Retry workspace setup"
                  onOpen={retryOwnedWorkspaceSelection}
                />
              </div>
            ) : null}
            {activeSession?.persistenceStatus === "failed" ? (
              <div
                role="alert"
                data-testid="session-persistence-state"
                className="flex items-center justify-between gap-3 border-b border-amber-500/20 bg-amber-500/10 px-4 py-2 text-sm text-amber-100"
              >
                <span>
                  This conversation is an unsaved draft. It remains available in
                  this tab.
                </span>
                <button
                  type="button"
                  className="rounded-md border border-amber-200/30 px-3 py-1 font-medium hover:bg-amber-500/15"
                  onClick={() => void retrySessionPersistence(activeSession.id)}
                >
                  Retry save
                </button>
              </div>
            ) : null}
            <TopNavBar
              isRightSidebarOpen={Boolean(activeSession) && isRightSidebarOpen}
              onToggleRightSidebar={handleToggleRightSidebar}
              threadTitle={threadTitle}
              taskTitle={taskTitle}
              activeSession={activeSession}
              onRenameSession={handleRenameSession}
              onPinSession={handlePinActiveSession}
              onUnpinSession={handleUnpinActiveSession}
              onArchiveSession={handleArchiveActiveSession}
              isAuthenticated={isAuthenticated}
              onConnectGitHub={login}
              environmentSummary={environmentSummary}
              isMobile={isMobile}
            />
          </>
        }
        sidebarOpen={isSidebarOpen}
        onSidebarOpenChange={setIsSidebarOpen}
      >
        {/* Main Workspace Layer */}
        <div className="flex min-h-0 flex-1 overflow-hidden relative bg-black">
          <AnimatePresence initial={false} mode="wait">
            {activeSessionId && activeSession ? (
              <SessionConversationSurface
                key={activeSessionId}
                sessionId={activeSessionId}
                runId={
                  activeSession.activeRunId ?? activeSession.latestRunId ?? ""
                }
                mode={activeSession.mode}
                initialProductMode={setupDrafts[activeSessionId]?.productMode}
                onInitialProductModeConsumed={(mode) => {
                  setSetupDrafts((current) => {
                    const draft = current[activeSessionId];
                    if (draft?.productMode !== mode) return current;
                    const consumed = { ...draft };
                    delete consumed.productMode;
                    return { ...current, [activeSessionId]: consumed };
                  });
                }}
                workspaceContext={
                  sessionWorkspaceContext?.sessionId === activeSession.id
                    ? sessionWorkspaceContext
                    : null
                }
                isSessionPersistenceReady={isSessionPersistenceReady(
                  activeSession.persistenceStatus,
                )}
                hasQueuedIntent={Boolean(
                  initialPromptSubmissions[activeSessionId],
                )}
                onServerProjectionAvailable={() =>
                  void refreshSessionProjection(activeSessionId)
                }
                onSummaryContextChange={handleSummaryContextChange}
                onRunIdChange={(runId) => {
                  recordSessionRun(activeSessionId, runId);
                }}
              >
                {({
                  chat,
                  productMode,
                  setProductMode,
                  savedSources,
                  showWorkspace,
                  registerFileCreatedRefresh,
                }) =>
                  showWorkspace ? (
                    <motion.div
                      key={`conversation-${activeSessionId}`}
                      initial={false}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 1 }}
                      transition={{ duration: 0 }}
                      className="absolute inset-0 flex"
                    >
                      <Workspace
                        sessionId={activeSessionId}
                        chat={chat}
                        savedReviewAccountId={isAuthenticated && hasVerifiedSession && !isLoading && !sessionCheckError && user
                          ? String(user.id)
                          : null}
                        productMode={productMode}
                        setProductMode={setProductMode}
                        registerFileCreatedRefresh={registerFileCreatedRefresh}
                        sessionTitle={activeSession.name}
                        sessionCreatedAt={activeSession.createdAt}
                        sessionUpdatedAt={activeSession.updatedAt}
                        repository={activeSession.repository || ""}
                        mode={activeSession.mode}
                        isSessionRunning={activeSession.status === "running"}
                        hasStartedSession
                        isWorkspaceContextReady={Boolean(
                          isWorkspaceContextResolved &&
                          activeSessionId === activeSession.id,
                        )}
                        sessionPersistenceStatus={
                          activeSession.persistenceStatus
                        }
                        onModeChange={(mode) =>
                          setSessionMode(activeSessionId, mode)
                        }
                        onSessionStatusChange={(runId, status) => {
                          applyCanonicalSessionStatus(activeSessionId, runId, status);
                          if (status === "completed" || status === "failed") {
                            void refreshSessionProjection(activeSessionId);
                          }
                        }}
                        initialPromptSubmission={
                          initialPromptSubmissions[activeSessionId] ?? null
                        }
                        onInitialPromptClaim={(id) =>
                          claimInitialPrompt(activeSessionId, id)
                        }
                        onInitialPromptStatusChange={(id, status) =>
                          updateInitialPromptStatus(activeSessionId, id, status)
                        }
                        onInitialPromptRetry={(id) =>
                          retryInitialPrompt(activeSessionId, id)
                        }
                        onInitialPromptHandled={(id) =>
                          settleInitialPrompt(activeSessionId, id)
                        }
                        onHookSettingsContextChange={
                          handleHookSettingsContextChange
                        }
                        isRightSidebarOpen={isRightSidebarOpen}
                        setIsRightSidebarOpen={setIsRightSidebarOpen}
                        rightSidebarWidth={rightSidebarWidth}
                        setRightSidebarWidth={setRightSidebarWidth}
                        reviewSidebarFocusRequest={reviewSidebarFocusRequest}
                        isGitReviewOpen={
                          isGitReviewOpen &&
                          gitReviewSessionId === activeSessionId
                        }
                        onGitReviewOpenChange={(open) => {
                          setIsGitReviewOpen(open);
                          setGitReviewSessionId(open ? activeSessionId : null);
                        }}
                        onTabChange={setActiveTab}
                        summaryActionRequest={summaryActionRequest}
                        savedSources={savedSources}
                        onOpenRepositoryPicker={handleOpenRepositoryPicker}
                      />
                    </motion.div>
                  ) : (
                    <motion.div
                      key={`setup-${activeSessionId}`}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={{ duration: 0.2 }}
                      className="absolute inset-0 flex"
                    >
                      <RunContextProvider
                        runId={activeSession.activeRunId}
                        sessionId={activeSession.id}
                      >
                        <AgentSetup
                          draftRef={setupDraftReaderRef}
                          sessionId={activeSessionId}
                          productMode={productMode}
                          onProductModeChange={setProductMode}
                          initialDraft={setupDrafts[activeSessionId]}
                          mode={activeSession.mode}
                          onModeChange={(mode) =>
                            setSessionMode(activeSessionId, mode)
                          }
                          isRightSidebarOpen={isRightSidebarOpen}
                          rightSidebarWidth={rightSidebarWidth}
                          setRightSidebarWidth={setRightSidebarWidth}
                          onCloseRightSidebar={() =>
                            setIsRightSidebarOpen(false)
                          }
                          reviewSidebarFocusRequest={reviewSidebarFocusRequest}
                          onRepoClick={handleOpenRepositoryPicker}
                          projects={visibleRepositories}
                          onProjectSelect={handleChooseExistingProject}
                          onBranchSelect={handleExplicitBranchSelect}
                          onNoProject={handleChooseNoProject}
                          onStart={(config) => {
                            setSessionMode(activeSessionId, config.mode);
                            const submission: InitialPromptSubmission = {
                              id: createInitialPromptSubmissionId(
                                crypto.randomUUID(),
                              ),
                              prompt: config.task,
                              attachments: config.attachments,
                              status: "queued",
                            };
                            const previous =
                              initialPromptSubmissionsRef.current[
                                activeSessionId
                              ];
                            if (previous) {
                              retireSubmissionIntent(
                                activeSessionId,
                                `client_msg_${previous.id}`,
                              );
                            }
                            updateInitialPromptSubmissions((current) => ({
                              ...current,
                              [activeSessionId]: submission,
                            }));
                          }}
                        />
                      </RunContextProvider>
                    </motion.div>
                  )
                }
              </SessionConversationSurface>
            ) : showShellSetupSurface && setupSession ? (
              <motion.div
                key={`setup-shell-${setupSession.id}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="absolute inset-0 flex"
              >
                <RunContextProvider
                  runId={null}
                  sessionId={setupSession.id}
                >
                  <AgentSetup
                    draftRef={setupDraftReaderRef}
                    sessionId={setupSession.id}
                    productMode={setupProductMode}
                    onProductModeChange={setSetupProductMode}
                    isRightSidebarOpen={isRightSidebarOpen}
                    rightSidebarWidth={rightSidebarWidth}
                    setRightSidebarWidth={setRightSidebarWidth}
                    onCloseRightSidebar={() => setIsRightSidebarOpen(false)}
                    reviewSidebarFocusRequest={reviewSidebarFocusRequest}
                    onRepoClick={handleOpenRepositoryPicker}
                    projects={visibleRepositories}
                    onProjectSelect={handleChooseExistingProject}
                    onNoProject={handleChooseNoProject}
                    onStart={async (config) => {
                      const sessionId = await createSession(
                        "New chat",
                        null,
                        config.mode,
                      );
                      inheritComposerSelection(sessionId);
                      clearContext();
                      setSetupDrafts((current) => ({
                        ...current,
                        [sessionId]: { task: "", imageAttachments: [], productMode: config.productMode },
                      }));
                      updateInitialPromptSubmissions((current) => ({
                        ...current,
                        [sessionId]: {
                          id: createInitialPromptSubmissionId(
                            crypto.randomUUID(),
                          ),
                          prompt: config.task,
                          attachments: config.attachments,
                          status: "queued",
                        },
                      }));
                    }}
                  />
                </RunContextProvider>
              </motion.div>
            ) : isPreparingSetupShell ? (
              <motion.div
                key="preparing-setup-shell"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="flex-1 flex flex-col items-center justify-center gap-3 text-zinc-500 text-sm"
              >
                <div className="animate-spin h-8 w-8 rounded-full border-2 border-zinc-700 border-t-zinc-100" />
                Preparing setup workspace...
              </motion.div>
            ) : (
              <motion.div
                key="empty"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                className="flex-1 flex items-center justify-center text-zinc-600 italic text-sm"
              >
                Select or create a task to get started
              </motion.div>
            )}
          </AnimatePresence>

          {showRepoPicker && isAuthenticated ? (
            <RepositoryPickerModal
              onRepoSelect={handleRepoSelect}
              onClose={() => setShowRepoPicker(false)}
            />
          ) : null}

          <SettingsDialog
            isOpen={isSettingsDialogOpen}
            environment={{ kind: "cloud", status: environment, project: settingsProject,
              chooseProject: verifiedUserId ? () => handleOpenRepositoryPicker() : undefined }}
            harnessClient={settingsScope ? hostedContext?.client ?? null : null}
            harnessScope={settingsScope}
            harnessAccountId={verifiedUserId ?? null}
            runId={
              isAuthenticated
                ? providerScopeRunId
                : undefined
            }
            workspaceId={providerScopeWorkspaceId ?? null}
            hookAudits={
              hookSettingsContext &&
              hookSettingsContext.sessionId === activeSessionId &&
              hookSettingsContext.workspaceId === providerScopeWorkspaceId
                ? hookSettingsContext.audits
                : []
            }
            initialSection={settingsInitialSection}
            onUnarchiveSession={unarchiveSession}
            onClose={() => setIsSettingsDialogOpen(false)}
          />
        </div>
      </WorkspaceFrame>
    </ClientShell>
    </CloudAgentProvider>
    </McpProvider>
  );
}

export default App;
