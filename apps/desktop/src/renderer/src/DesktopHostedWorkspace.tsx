import { isSetupPrompt } from "@legioncode/sdk/cloud-skills";
import { DesktopSavedReads } from "./DesktopSavedRead";
import { useDesktopBrowserDraft, type BrowserDraftBinding } from "./DesktopBrowserDraft";
import {
  WorkerAdmission, AuthorizedRepositoryPicker, ChatErrorNotice, ClientShell, CloudAgentProvider, CloudDestinationToast, useCloudDraftCheckout, CloudEnvironments, ComposerWorkspaceBar, ProjectChooser,
  ResumeCloudSetup, type SetupChat, ConversationHero, EnvironmentSummaryMenu, PickerModal,
  SubagentWorkspace, WorkspaceFrame, WorkspaceReviewControls, WorkspaceSummaryLayout, WorkspaceTopBar,
  clampRightSidebarWidth, useRightSidebarWidth, newChatProductMode, useDevicePreferences,
  loadStoredProductMode, persistProductMode, readDevicePreferences,
  useChatImageAttachmentDraft, type ChatImageAttachmentDraftBinding, type HostedNativeDraft, type SettingsSection,
} from "@legioncode/client-ui";
import { DesktopProjectSidebar, useProjectNavigation } from "./DesktopProjectNavigation";
import { cloudDestination, RunIdSchema, sameConversationScope, type ConversationScope, type HostedWorkspaceConfiguration } from "@legioncode/sdk";
import { runIdFromTurnId, type HostedSessionPullRequestsResponse } from "@repo/platform-protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BYOKResolution } from "@repo/shared-types";
import { DesktopBranchPicker } from "./DesktopBranchPicker";
import { DesktopProjectSources } from "./DesktopProjectSources";
import type { DesktopBuildInfo, WorkspacePickRequest } from "../../shared/desktop-api";
import { createHostedDesktopClient } from "./createHostedDesktopClient";
import { DesktopHostedComposer, type DesktopHostedComposerDraft } from "./DesktopHostedComposer";
import {
  DesktopHostedConversation, useDesktopHostedSavedReviewCustody, type DesktopHostedReviewTurn,
} from "./DesktopHostedConversation";
import { DesktopHostedRightPanel } from "./DesktopHostedRightPanel";
import { boundScope, useDesktopHostedInputQueueCustody } from "./DesktopHostedInputQueue";
import { DesktopHostedSettingsDialog } from "./DesktopHostedSettingsDialog";
import type { DesktopHostedAccountControls } from "./useDesktopHostedAccount";
import { useDesktopHostedComposerHandoff } from "./useDesktopHostedComposerHandoff";
import { useDesktopHostedProviderSettings } from "./useDesktopHostedProviderSettings";
import { useDesktopRepositoryPicker } from "./useDesktopRepositoryPicker";
import type { DesktopCloudProjects } from "./useDesktopHostedSessions";

/** Hosted metadata and SDK commands adapt the same shared workspace used by Web. */
export function DesktopHostedWorkspace({ active, build, account, cloud, onPlacementChange, onOpenLocal }: {
  onOpenLocal: (request: WorkspacePickRequest) => void;
  active: boolean;
  build: DesktopBuildInfo;
  account: DesktopHostedAccountControls;
  cloud: DesktopCloudProjects;
  onPlacementChange: (placement: "local" | "cloud") => void;
}) {
  const navigation = useProjectNavigation();
  const { accountId, accountKey, binding, metadataClient, sessions } = cloud;
  const inputQueueCustody = useDesktopHostedInputQueueCustody(accountKey);
  const savedReviewCustody = useDesktopHostedSavedReviewCustody(accountKey);
  const { drafts, setDrafts, draftKeyFor, emptyDraft } = cloud;
  const [selections, setSelections] = useState<Record<string, BYOKResolution>>({});
  const draftRevisions = useRef(new Map<string, number>());
  const submittedDrafts = useRef(new Map<string, { key: string; revision: number;
    images: readonly string[]; imageDraft: ChatImageAttachmentDraftBinding;
    input: string; annotationIds: readonly string[]; browserDraft: BrowserDraftBinding;
    moveBrowserDraft: (from: string, to: string) => void }>());
  const submittedOwner = useRef(accountKey);
  const sectionDraft = useRef<(id: string) => void>(undefined);
  useEffect(() => { sectionDraft.current = undefined; }, [active, accountKey]);
  useEffect(() => { if (sessions.selectedSession) sectionDraft.current = undefined; }, [sessions.selectedSession]);
  if (submittedOwner.current !== accountKey) {
    submittedDrafts.current.clear();
    submittedOwner.current = accountKey;
  }
  const settleAcceptedDraft = (outgoing: HostedNativeDraft, confirmedKey?: string) => {
    const source = submittedDrafts.current.get(outgoing.id);
    if (!source) return;
    // The source binding retains its original cell, even after welcome/task navigation.
    for (const id of source.images) source.imageDraft.remove(id);
    const destination = confirmedKey ?? source.key;
    source.browserDraft.remove(source.annotationIds);
    source.moveBrowserDraft(source.key, destination);
    const moved = source.imageDraft.moveToScope(destination);
    const revision = draftRevisions.current.get(source.key) ?? 0;
    const migrate = moved && destination !== source.key && !draftRevisions.current.has(destination);
    if (migrate) {
      draftRevisions.current.set(destination, revision);
      draftRevisions.current.delete(source.key);
    }
    setDrafts((previous) => {
      const original = previous[source.key];
      if (!original) return previous;
      const remaining = revision === source.revision && original.input === source.input
        ? { ...original, input: "" } : original;
      if (migrate && !previous[destination]?.input) {
        const next = { ...previous, [destination]: remaining };
        delete next[source.key];
        return next;
      }
      return remaining === original ? previous : { ...previous, [source.key]: remaining };
    });
    submittedDrafts.current.delete(outgoing.id);
  };
  const handoff = useDesktopHostedComposerHandoff({
    accountKey,
    accountId,
    sessions: sessions.sessions,
    createSession: sessions.createSession,
    retrySessionCreation: sessions.retryPendingCreation,
    onAccepted: (capture) => {
      // Clear only the admitted text. Typing a newer draft must survive a late acknowledgement.
      const keys = capture.session ? [draftKeyFor(capture.session.id, capture.workspaceId)] : [];
      setSelections((previous) => ({ ...previous,
        ...Object.fromEntries(keys.map((key) => [key, capture.selection])) }));
      settleAcceptedDraft(capture.draft, capture.session ? draftKeyFor(capture.session.id, capture.workspaceId) : undefined);
    },
  });
  const actualSession = sessions.selectedSession;
  const session = actualSession ? handoff.bindingSessionFor(actualSession) : null;
  const savedRunId = session?.activeRunId ?? session?.latestRunId ?? null;
  const runId = savedRunId && RunIdSchema.safeParse(savedRunId).success ? savedRunId : null;
  const workspaceId = session ? session.workspaceId : sessions.workspaceSelection?.workspaceId ?? null;
  const captured = handoff.captureFor(session?.id ?? null, workspaceId ?? undefined);
  const pendingWelcome = handoff.captureFor(null);
  const creationRecovery = pendingWelcome?.phase === "creation-unconfirmed" ? pendingWelcome : null;
  const draftKey = draftKeyFor(session?.id ?? null, workspaceId);
  const browserDrafts = useDesktopBrowserDraft(draftKey);
  const imageScopeKey = captured && captured.phase !== "accepted"
    ? submittedDrafts.current.get(captured.draft.id)?.key ?? draftKey : draftKey;
  const imageDraft = useChatImageAttachmentDraft(active && Boolean(binding), [], {
    ownerKey: accountKey ?? "signed-out", scopeKey: imageScopeKey, viewActive: active,
  });
  // Every fresh composer inherits the current workspace preference. Only
  // existing chats and in-flight submissions retain their own selection.
  const initialSelection = captured?.selection ?? (session ? selections[draftKey] : undefined);
  // The server authorizes provider preferences against the current active
  // workspace even for an unbound chat. Never copy that repository into a draft.
  const providerWorkspaceId = workspaceId ?? sessions.workspaces.find(item =>
    item.selected && item.workspace.status === "active" && item.workspace.userId === accountId)?.workspace.id;
  const workspaceClient = useMemo(() => binding && providerWorkspaceId
    ? createHostedDesktopClient({ ...binding, expectedWorkspaceId: providerWorkspaceId }, { clientVersion: build.version }) : null,
  [binding, providerWorkspaceId, build.version]);
  const selectedSessionId = session?.id ?? null;
  const pullRequestOwnerKey = active && workspaceClient && selectedSessionId && session?.workspaceId
    ? JSON.stringify([accountKey, session.workspaceId, selectedSessionId]) : null;
  const [pullRequestRevision, setPullRequestRevision] = useState(0);
  const [pullRequestRead, setPullRequestRead] = useState<{
    key: string;
    result: HostedSessionPullRequestsResponse;
  } | null>(null);
  const pullRequestKey = pullRequestOwnerKey
    ? JSON.stringify([pullRequestOwnerKey, runId,
      actualSession?.lastTerminalTurnId, actualSession?.updatedAt, pullRequestRevision])
    : null;
  const pullRequestResult = !pullRequestKey ? null
    : pullRequestRead?.key === pullRequestKey ? pullRequestRead.result : undefined;
  useEffect(() => {
    if (!pullRequestKey || !workspaceClient || !selectedSessionId) return;
    const controller = new AbortController();
    const unavailable = { status: "unavailable", sessionId: selectedSessionId } as const;
    void workspaceClient.getSessionPullRequests(selectedSessionId, controller.signal).then((result) => {
      if (!controller.signal.aborted) setPullRequestRead({
        key: pullRequestKey,
        result: result.sessionId === selectedSessionId ? result : unavailable,
      });
    }).catch(() => {
      if (!controller.signal.aborted) setPullRequestRead({ key: pullRequestKey, result: unavailable });
    });
    return () => controller.abort();
  }, [pullRequestKey, selectedSessionId, workspaceClient]);
  const projectName = session
    ? sessions.workspaceContext?.repository?.name ?? session.repository?.split("/").at(-1) ?? (session.workspaceId ? "Cloud project" : "No project")
    : sessions.workspaceSelection?.workspaceName.split("/").at(-1);
  const provider = useDesktopHostedProviderSettings({ client: workspaceClient,
    binding: binding && providerWorkspaceId ? { ...binding, workspaceId: providerWorkspaceId,
      ...(workspaceId && runId ? { runId } : {}), ...(workspaceId && session ? { sessionId: session.id } : {}) } : null,
    enabled: Boolean(binding && providerWorkspaceId), viewActive: active, initialSelection });
  const [sidebarOpen, setSidebarOpen] = useState(() => !window.matchMedia("(max-width: 1023px)").matches);
  const [rightOpen, setRightOpen] = useState(false);
  const [rightWidth, setRightWidth] = useRightSidebarWidth();
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [review, setReview] = useState<{ view: object; value: DesktopHostedReviewTurn } | null>(null);
  const [latestSavedReview, setLatestSavedReview] = useState<typeof review>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const environmentScope = JSON.stringify([accountKey, workspaceId, session?.id]);
  const viewKey = JSON.stringify([accountKey, workspaceId, session?.id, session?.threadId, runId]);
  const welcomeNavigation = useRef(0);
  const renderedWelcomeNavigation = welcomeNavigation.current;
  const project = sessions.workspaceSelection;
  const welcomeComposerKey = JSON.stringify([viewKey, renderedWelcomeNavigation, project?.repoId,
    project?.repository.providerRepoId, project?.selectedBranch]);
  const reviewView = useMemo(() => ({ viewKey, active, workspaceClient }), [viewKey, active, workspaceClient]);
  const current = useRef({ active, accountKey, reviewView, pullRequestOwnerKey, welcomeComposerKey });
  current.current = { active, accountKey, reviewView, pullRequestOwnerKey, welcomeComposerKey };
  const refreshPublishedPullRequests = useCallback(() => {
    // A draft belongs to its task even if the selected review or run changed while it was publishing.
    if (pullRequestOwnerKey && current.current.pullRequestOwnerKey === pullRequestOwnerKey)
      setPullRequestRevision((revision) => revision + 1);
  }, [pullRequestOwnerKey]);
  const selectedReview = review?.view === reviewView ? review.value : null;
  const summaryReview = selectedReview ?? (latestSavedReview?.view === reviewView ? latestSavedReview.value : null);
  // A selected saved edit can belong to an earlier run than the live inspector.
  const reviewRunId = useMemo(() => {
    if (!summaryReview) return undefined;
    try { return runIdFromTurnId(summaryReview.turnId); }
    catch { return null; }
  }, [summaryReview]);
  const rememberLatestReview = useCallback((value: DesktopHostedReviewTurn | null) => {
    if (current.current.reviewView === reviewView) setLatestSavedReview(value ? { view: reviewView, value } : null);
  }, [reviewView]);
  const openSavedReview = (value: DesktopHostedReviewTurn) => {
    if (!current.current.active || current.current.reviewView !== reviewView) return;
    setReview({ view: reviewView, value });
    setRightOpen(true);
  };
  const branch = session ? sessions.workspaceContext?.runBranch ?? captured?.draft.firstTurnRepository?.branch ?? sessions.workspaceContext?.selectedBranch ?? ""
    : sessions.workspaceSelection?.selectedBranch ?? "";
  useEffect(() => {
    const query = window.matchMedia("(max-width: 1023px)");
    const close = () => { if (query.matches) setSidebarOpen(false); };
    query.addEventListener("change", close);
    return () => query.removeEventListener("change", close);
  }, []);
  useEffect(() => { setActionError(null); }, [accountKey]);
  const closeCompactSidebar = () => { if (window.matchMedia("(max-width: 1023px)").matches) setSidebarOpen(false); };
  const invalidateWelcomeHandoff = () => {
    welcomeNavigation.current += 1;
    handoff.relinquishAutomaticHandoffOnNavigation();
  };
  const navigate = (operation: () => void) => {
    invalidateWelcomeHandoff();
    setActionError(null);
    closeCompactSidebar();
    operation();
  };
  const perform = async (operation: () => Promise<unknown>) => {
    const owner = accountKey;
    try { await operation(); }
    catch { if (current.current.accountKey === owner) setActionError("The cloud task change could not be confirmed. Reload before retrying."); }
  };
  // A foreground read preserves the local draft, even if Web selected a different
  // workspace for setup. Only an explicit project choice can restore that selection.
  const needsWorkspaceSelection = (id: string) => id !== project?.workspaceId ||
    !sessions.workspaces.some(item => item.workspace.id === id && item.selected) ||
    (!session && Boolean(provider.provider.error));
  const createNewChat = (selectedWorkspaceId?: string) => navigate(() => {
    if (!selectedWorkspaceId || !needsWorkspaceSelection(selectedWorkspaceId)) return sessions.selectNewChat();
    void perform(async () => {
      const item = sessions.workspaces.find(entry => entry.workspace.id === selectedWorkspaceId);
      if (!item || item.workspace.status !== "active") throw new Error("Cloud workspace is unavailable.");
      const { owner, name } = item.repository;
      const selectedBranch = selectedWorkspaceId === project?.workspaceId
        ? project.selectedBranch : item.workspace.lastSelectedBranch;
      await sessions.selectWorkspace({ repository: { owner, name }, selectedBranch }, selectedWorkspaceId);
      // A different project or session gets a fresh provider controller on navigation.
      if (!session && selectedWorkspaceId === workspaceId) await provider.refresh("reselect");
    });
  });
  const { pickerOpen, openPicker, closePicker, restoreGitHubAccess, closeSettings } = useDesktopRepositoryPicker({
    active, account, canOpen: Boolean(binding && !sessions.pendingCreation && !sessions.mutating), settings, setSettings,
  });
  const [sourcesOpen, setSourcesOpen] = useState<false | "new-project" | "git-url">(false);
  const openSources = () => setSourcesOpen("new-project");
  useEffect(() => setSourcesOpen(false), [active, accountKey]);
  const openSetup = async (chat: SetupChat) => {
    await cloud.startSetup(chat);
    closeSettings();
  };
  const renderEnvironment = (locked = false, messages?: readonly { role: string; content: string }[]) => active && workspaceClient && workspaceId &&
    <CloudEnvironments project={{ client: workspaceClient, workspaceId, scopeKey: environmentScope, openSetup }}
      composer={{ input: draft.input, messages, onChange: input => changeDraft({ input }),
        disabled: Boolean(locked || sessions.pendingCreation || sessions.mutating || captured?.locked) }} />;
  const [destination, setDestination] = useState<HostedWorkspaceConfiguration>();
  const [destinationRefresh, refreshDestination] = useState(0);
  const confirmedDestination = project && destination?.workspaceId === project.workspaceId &&
    destination.repository.providerRepoId === project.repository.providerRepoId &&
    destination.selectedBranch === project.selectedBranch ? destination : undefined;
  const { newChatPermissions } = useDevicePreferences();
  // A real Cloud task survives sign-in generations. Welcome drafts must never
  // seed another task, even when it uses the same project.
  const permissionKey = binding && session ? JSON.stringify([binding.target, binding.accountId, session.id]) : null;
  const savedMode = useMemo(() => permissionKey
    ? loadStoredProductMode(permissionKey, newChatProductMode(readDevicePreferences().newChatPermissions))
    : undefined, [permissionKey]);
  const chosenMode = drafts[draftKey]?.productMode;
  useEffect(() => {
    if (permissionKey && chosenMode) persistProductMode(permissionKey, chosenMode);
  }, [permissionKey, chosenMode]);
  const draft = drafts[draftKey] ?? (captured && captured.phase !== "accepted" ? {
    input: submittedDrafts.current.get(captured.draft.id)?.input ?? captured.draft.prompt, mode: captured.draft.configuration.mode ?? "build",
    productMode: captured.draft.configuration.productMode ?? "ask_always",
    reasoningEffort: captured.draft.configuration.reasoningEffort,
  } : { ...emptyDraft, productMode: savedMode ?? newChatProductMode(newChatPermissions) });
  const localUnavailable = session ? undefined
    : sessions.pendingCreation || sessions.mutating || captured?.locked
      ? "Confirm the current Cloud request before switching locations."
      : imageDraft.isReading || imageDraft.attachments.length || browserDrafts.draft.entries.length || draft.setupLaunch?.matches(draft.input)
        ? "Finish or remove Cloud attachments and setup instructions before switching locations."
        : undefined;
  const openLocalComposer = (chooseFolder: boolean) => {
    if (!active || localUnavailable) return;
    if (session) {
      if (chooseFolder) onOpenLocal("open-folder");
      else onPlacementChange("local");
      return;
    }
    // A location change copies editable text only. Leave the Cloud draft and
    // its submission identity, permissions and provider binding in their scope.
    navigate(() => navigation.open("local", {
      kind: "local-welcome", input: draft.input, cloudProject: workspaceId, chooseFolder,
    }));
  };
  const renderWorkspaceBar = (locked = false) => <ComposerWorkspaceBar key={destinationRefresh}
    scopeKey={session ? viewKey : welcomeComposerKey} onDestination={setDestination} projectless={!workspaceId}
    cloudProjects={active && binding && !workspaceId && !sessions.pendingCreation && !sessions.mutating ? {
      items: cloud.projectItems, loading: sessions.loading,
      onOpen: id => id ? createNewChat(id) : openPicker(),
    } : undefined}
    environments={active && workspaceClient && workspaceId ? { project: { client: workspaceClient, workspaceId, scopeKey: viewKey, openSetup },
      composer: { input: draft.input, onChange: input => changeDraft({ input }),
        disabled: Boolean(locked || sessions.pendingCreation || sessions.mutating || captured?.locked) } } : undefined}
    branchControl={<>{active && !session && project && metadataClient && !sessions.pendingCreation && !sessions.mutating &&
      <DesktopBranchPicker key={welcomeComposerKey} branch={project.selectedBranch}
        load={async () => {
          const { branches } = await metadataClient.listRepositoryBranches({ owner: project.repository.owner, repo: project.repository.name });
          return { refs: branches.map(item => item.name) };
        }}
        onSelect={selectedBranch => navigate(() => void perform(() => sessions.selectWorkspace({
          repository: { owner: project.repository.owner, name: project.repository.name }, selectedBranch,
        })))} />}</>}
    renderProjectTrigger={trigger => (
      <ProjectChooser key={viewKey} currentProject={workspaceId ?? undefined}
        projects={sessions.workspaces.filter(item => item.workspace.status === "active")
          .map(({ workspace }) => ({ id: workspace.id, label: workspace.name }))}
        onSelect={id => { if (id !== workspaceId || (!session && needsWorkspaceSelection(id))) createNewChat(id); }}
        onNewProject={openSources}
        onGitHub={openPicker}
        onClone={() => setSourcesOpen("git-url")}
        onOpenFolder={localUnavailable ? undefined : () => openLocalComposer(true)}
        onNoProject={() => navigate(() => sessions.selectNewChat({ clearProject: true }))}>
        {trigger}
      </ProjectChooser>
    )}
    project={{ label: projectName ?? "Choose project",
      unavailableReason: !binding ? "Connect your hosted account to choose a project."
        : sessions.pendingCreation ? "Confirm the pending task before changing projects."
        : sessions.mutating ? "Wait for the current project change." : undefined }}
    localMachine={{ name: build.machineName, platformLabel: build.platform === "darwin" ? "This Mac" : "This computer" }}
    placement="cloud" placementOptions={[{ value: "local", unavailableReason: localUnavailable }, { value: "cloud" }]}
    onPlacementChange={next => next === "local" ? openLocalComposer(false) : onPlacementChange(next)}
    disabledReason={!active ? "This view is not active." : undefined} />;
  const draftCheckout = useCloudDraftCheckout({
    client: active ? workspaceClient : null, scope: viewKey, sessionId: session?.id, workspaceId,
    repository: session?.repository, branch, destination, input: draft.input, mode: draft.mode, productMode: draft.productMode,
    reload: () => { setDestination(undefined); refreshDestination(n => n + 1); void sessions.reload(); },
  });
  const changeDraft = (patch: Partial<DesktopHostedComposerDraft>) => {
    draftRevisions.current.set(draftKey, (draftRevisions.current.get(draftKey) ?? 0) + 1);
    setDrafts((previous) => ({ ...previous, [draftKey]: { ...(previous[draftKey] ?? draft), ...patch } }));
  };
  const rememberDraft = (outgoing: HostedNativeDraft, annotationIds: readonly string[]) => submittedDrafts.current.set(outgoing.id,
    { key: draftKey, revision: draftRevisions.current.get(draftKey) ?? 0, imageDraft,
      images: outgoing.imageAttachments?.map((image) => image.id) ?? [], input: draft.input,
      annotationIds, browserDraft: browserDrafts.draft, moveBrowserDraft: browserDrafts.move });
  const connectProvider = () => setSettings("connect");
  const manageAgents = () => setSettings("agents");
  const manageModels = () => setSettings("models");
  const metadataReads = useRef<{ owner: string | null; seen: Set<string> }>({ owner: accountKey, seen: new Set() });
  if (metadataReads.current.owner !== accountKey) metadataReads.current = { owner: accountKey, seen: new Set() };
  const [checkout, setCheckout] = useState<{ view: object; scope: ConversationScope } | null>(null);
  const observe = useCallback((controller: Parameters<typeof handoff.observe>[0] | null) => {
    const scope = actualSession && !actualSession.archivedAt ? boundScope(controller, actualSession) : null;
    setCheckout(previous => scope && scope.runId === runId
      ? previous?.view === reviewView && sameConversationScope(previous.scope, scope)
        ? previous : { view: reviewView, scope }
      : null);
    if (!controller || !actualSession) return;
    handoff.observe(controller, actualSession);
    const projection = controller.activeProjection;
    if (!projection || projection.lastSequence === 0 || !controller.scope) return;
    const key = JSON.stringify([actualSession.id, controller.scope.turnId, Boolean(projection.terminal)]);
    if (metadataReads.current.owner !== accountKey || metadataReads.current.seen.has(key)) return;
    metadataReads.current.seen.add(key);
    void sessions.reload();
  }, [handoff.observe, actualSession, accountKey, sessions.reload, reviewView, runId]);
  const cloudError = sessions.error ?? (sidebarOpen ? null : actionError);

  return <>
    {active && draftCheckout.notice}
    {active && !session && captured?.phase === "destination-rejected" && captured.error &&
      <CloudDestinationToast message={captured.error}
        onOpenGit={captured.repositoryAccessDenied ? () => setSettings("git") : undefined}
        onDismiss={() => handoff.dismissDestinationError(captured.draft.id)}
        onReload={() => {
          setDestination(undefined);
          refreshDestination(n => n + 1);
          void sessions.reload();
        }} />}
    <CloudAgentProvider sessionId={session?.id} client={active ? workspaceClient : null} workspaceId={workspaceId}>
    <ClientShell>
      <DesktopSavedReads thread={session ? "cloud/" + session.id : undefined} scope={viewKey} show={setRightOpen}>
      <SubagentWorkspace scope={JSON.stringify([active, accountKey, accountId, workspaceId, session?.id, session?.threadId])} show={() => setRightOpen(true)}>
      <WorkspaceFrame
        environmentProject={active && workspaceClient && workspaceId ? {
          client: workspaceClient, workspaceId, scopeKey: environmentScope, sessionTitle: session?.title, terminal: session?.lastTerminalTurn, openSetup,
        } : undefined}
        onShowRightPanel={() => setRightOpen(true)}
        inspector={active && accountKey && workspaceClient && session?.repository ? {
          client: workspaceClient, account: accountKey, sessionId: session.id, repository: session.repository,
          workspaceId, turnId: summaryReview?.turnId ?? session.lastTerminalTurnId, reviewRunId,
          runId: session.threadId || session.lastTerminalTurnId ? runId ?? undefined : undefined,
        } : undefined} className="desktop-workspace-frame" sidebarOpen={active && sidebarOpen}
        onSidebarOpenChange={setSidebarOpen}
        sidebar={<DesktopProjectSidebar location="cloud" localMachineName={build.machineName} visible={active && sidebarOpen}
          mutationError={actionError === sessions.error ? undefined : actionError ?? undefined}
          onSelect={(id) => navigate(() => sessions.selectSession(id))}
          onCreate={binding ? id => {
            sectionDraft.current = undefined;
            createNewChat(id);
          } : undefined}
          onCreateInSection={binding ? place => {
            createNewChat();
            sectionDraft.current = id => place(id, "hosted");
          } : undefined}
          onAddWorkspace={binding ? openPicker : undefined} onNewProject={openSources}
          pullRequestUnavailableReason="Open the task to see its pull requests."
          onOpenSettings={(section = "general") => { closeCompactSidebar(); setSettings(section); }}
          onClose={() => setSidebarOpen(false)} />}
        topBar={<WorkspaceTopBar projectName={workspaceId ? projectName ?? null : null} title={session?.title ?? "New thread"}
          threadActions={active && actualSession ? {
            id: actualSession.id, platform: "desktop", pinned: Boolean(actualSession.pinnedAt),
            unavailable: sessions.mutating ? "Wait for the current cloud change to finish." : undefined,
            rename: async title => { await sessions.renameSession(actualSession.id, title); },
            togglePin: async () => {
              if (actualSession.pinnedAt) await sessions.unpinSession(actualSession.id);
              else await sessions.pinSession(actualSession.id);
            },
            archive: async () => { await sessions.archiveSession(actualSession.id); },
          } : undefined}
          actions={<>
          {active && session && (runId || session.repository) ? <EnvironmentSummaryMenu enableKeyboardShortcut key={draftKey} repo={branch ? { default_branch: branch } : null}
            location={{ kind: "cloud", name: sessions.workspaces.find(entry => entry.workspace.id === workspaceId)?.workspace.name.trim()
              || session.repository || "Cloud" }}
            branch={branch} readOnlyBranch reviewFiles={summaryReview?.files}
            onOpenChanges={summaryReview ? () => openSavedReview(summaryReview) : undefined}
            pullRequestResult={pullRequestResult}
            onOpen={refreshPublishedPullRequests} onRetryPullRequests={refreshPublishedPullRequests} /> : null}
          {!rightOpen ? <WorkspaceReviewControls onToggleRightSidebar={() => setRightOpen(true)} /> : null}
        </>} />}
        rightPanel={active ? <DesktopHostedRightPanel browserDraft={browserDrafts.draft} browserImageDraft={binding ? imageDraft : undefined} review={summaryReview} selectedTurn={selectedReview !== null}
          checkout={workspaceClient && checkout?.view === reviewView ? { client: workspaceClient, scope: checkout.scope } : null}
          onLatestTurn={() => setReview(null)} visible={rightOpen}
          onClose={() => setRightOpen(false)}
          onShow={() => setRightOpen(true)}
          onResize={(width) => setRightWidth(clampRightSidebarWidth(width))} /> : undefined}
        rightPanelVisible={rightOpen} rightPanelWidth={rightWidth} rightPanelLabel="Right sidebar">
        <WorkspaceSummaryLayout allowInline={false}>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="mx-auto max-h-[40%] w-full max-w-4xl shrink-0 space-y-2 overflow-y-auto px-3 pt-3 empty:hidden sm:px-6">
              {cloudError ? <ChatErrorNotice message={cloudError}
                remediation="Your saved cloud tasks remain on the hosted service."
                actionLabel="Reload cloud tasks" onOpen={() => { setActionError(null); void sessions.reload(); }} /> : null}
              {creationRecovery?.error ? <ChatErrorNotice message={creationRecovery.error}
                remediation="Recover the same task creation before submitting its kept prompt."
                actionLabel="Retry unchanged task creation" onOpen={creationRecovery.retryable ? () => void handoff.retryCreation() : undefined} /> : null}
              {!session && pendingWelcome?.session && pendingWelcome.retryable ? <ChatErrorNotice
                message="Your kept message belongs to an existing cloud task."
                remediation="Open that task to send the unchanged message explicitly."
                actionLabel="Open kept task" onOpen={() => sessions.selectSession(pendingWelcome.session!.id)} /> : null}
              {captured?.phase === "repository-mismatch" ? <ChatErrorNotice message={captured.error ?? "The selected repository or branch changed."}
                actionLabel="New task" onOpen={() => createNewChat()} /> : captured?.error && captured.phase !== "creation-unconfirmed" && captured.phase !== "destination-rejected"
                ? <ChatErrorNotice message={captured.error} remediation={captured.phase === "cancelled"
                    ? "Review your draft before sending." : "The unchanged message is retained. Confirm delivery before sending another prompt."}
                  actionLabel="Reload cloud tasks" onOpen={() => void sessions.reload()} /> : null}
            </div>
            <WorkerAdmission client={metadataClient} owner={accountId} session={session} refresh={sessions.reload}>
            {binding && workspaceClient && session && runId ? <DesktopHostedConversation
              key={JSON.stringify([accountKey, session.id, workspaceId, runId])}
              canFinishSubmission={handoff.canFinishSubmission}
              submissionLocked={Boolean(captured?.locked)}
              client={workspaceClient} binding={binding} session={session} runId={runId}
              inputQueueCustody={inputQueueCustody}
              savedReviewCustody={savedReviewCustody}
              cloudSetup={isSetupPrompt(draft.input) || (!draft.input && session.title?.startsWith("Set up "))} active={active} projectName={projectName} onControllerReady={observe}
              onAcceptedDraft={(outgoing) => {
                if (current.current.accountKey !== accountKey) return;
                settleAcceptedDraft(outgoing);
              }}
              onSessionRefresh={sessions.reload}
              onPullRequestPublished={refreshPublishedPullRequests}
              onReviewTurn={openSavedReview}
              onLatestSavedReview={rememberLatestReview}
              renderComposer={({ layout, controller, composerHidden, queuePanel, pendingDelivery, onFollowUpSubmit, canFollowUp }) => <>
                {queuePanel}
                {!controller.isSubmitting && captured?.retryable ? <ChatErrorNotice message={captured.phase === "waiting"
                  ? "Your kept message is ready to send." : "The last message's delivery is not confirmed."}
                  remediation="Retry only the unchanged message, or reload its saved status."
                  actionLabel="Retry unchanged message" onOpen={() => void handoff.retryUnchanged(controller, session)} /> : null}
                {layout === "hero" && !composerHidden && !controller.canonicalMessages.length && !draft.input && workspaceId &&
                  session.title?.startsWith("Set up ") && <ResumeCloudSetup title={session.title} sessionId={session.id}
                    project={{ client: workspaceClient, workspaceId, scopeKey: viewKey }}
                    restore={(input, setupLaunch) => changeDraft({ input, setupLaunch, productMode: "ask_always" })} />}
                {(layout !== "hero" || isSetupPrompt(draft.input)) && !composerHidden && renderEnvironment(Boolean(controller.pendingDraft || pendingDelivery || controller.isSubmitting || controller.canStop), controller.canonicalMessages)}
                <DesktopHostedComposer workspaceId={workspaceId} draft={draft} imageDraft={imageDraft} browserDraft={browserDrafts.draft} onDraftChange={changeDraft} controls={provider}
                  allowSetup={layout === "hero" && !controller.canonicalMessages.length && session.repository === draft.setupLaunch?.repository}
                  scopeKey={viewKey} active={active} layout={layout} isHidden={composerHidden}
                  workspaceBar={layout === "hero" ? renderWorkspaceBar(Boolean(controller.pendingDraft || pendingDelivery || controller.isSubmitting || controller.canStop)) : undefined}
                  configurationLocked={Boolean(captured?.locked || controller.pendingDraft || pendingDelivery)}
                  busy={controller.isSubmitting || controller.isStopping || controller.canStop || Boolean(captured?.canStopStartup)}
                  canStop={controller.canStop || Boolean(captured?.canStopStartup)}
                  onStop={captured?.canStopStartup ? () => handoff.stopStartup(captured.draft.id) : controller.stop}
                  onConnectProvider={connectProvider} onManageAgents={manageAgents} onManageModels={manageModels}
                  unavailableReason={pendingDelivery ? "Confirm the unchanged queued input before sending another."
                    : captured?.phase === "repository-mismatch" ? "Start a new task for the selected repository and branch."
                      : !controller.canSubmit && !canFollowUp ? "Read the current cloud task's saved status before sending." : undefined}
                  onFollowUpSubmit={canFollowUp ? (outgoing, selection, delivery, annotationIds) => {
                    rememberDraft(outgoing, annotationIds);
                    return onFollowUpSubmit(outgoing, selection, delivery);
                  } : undefined}
                  onSubmit={async (outgoing, selection, annotationIds) => {
                    // An idle task created in Web has a session but no first-turn checkout yet.
                    if (session.repository && !session.threadId && !session.lastTerminalTurnId &&
                        !controller.canonicalMessages.length && !captured?.locked) {
                      if (!await draftCheckout.verify() || !destination || !workspaceId ||
                          current.current.reviewView !== reviewView || !current.current.active) return false;
                      outgoing = { ...outgoing, firstTurnRepository: {
                        workspaceId, repositoryId: destination.repository.id,
                        providerRepoId: destination.repository.providerRepoId, branch: destination.selectedBranch,
                      } };
                    }
                    rememberDraft(outgoing, annotationIds);
                    setSelections((previous) => ({ ...previous, [draftKey]: selection }));
                    return handoff.submit(controller, session, outgoing, selection);
                  }} />
              </>} /> : <div className="flex min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6 sm:py-4">
              <ConversationHero projectName={projectName}
                onNoProject={!sessions.mutating && !sessions.pendingCreation ? () => navigate(() => sessions.selectNewChat({ clearProject: true })) : undefined}
                showProjectChip={false} onProjectClick={openSources}>
                <DesktopHostedComposer workspaceId={workspaceId} draft={draft} imageDraft={imageDraft} browserDraft={browserDrafts.draft} onDraftChange={changeDraft} controls={provider}
                  active={active} scopeKey={viewKey} layout="hero" workspaceBar={renderWorkspaceBar()}
                  configurationLocked={sessions.pendingCreation} busy={sessions.mutating || Boolean(captured?.canStopStartup)}
                  canStop={Boolean(captured?.canStopStartup)}
                  onStop={captured?.canStopStartup ? () => handoff.stopStartup(captured.draft.id) : undefined}
                  onConnectProvider={connectProvider} onManageAgents={manageAgents} onManageModels={manageModels}
                  unavailableReason={!binding ? "Connect your hosted account before sending."
                    : session ? "This saved task needs a valid hosted run. Choose another task or start a new chat."
                    : !providerWorkspaceId ? "Connect a Cloud workspace to authorize your model."
                    : project && !confirmedDestination ? "Confirm the branch and environment in the Cloud menu."
                      : sessions.pendingCreation ? "Confirm the pending cloud task before sending again." : undefined}
                  onSubmit={(outgoing, selection, annotationIds) => {
                    if (session || (project && !confirmedDestination) || !current.current.active || current.current.welcomeComposerKey !== welcomeComposerKey ||
                      welcomeNavigation.current !== renderedWelcomeNavigation) throw new Error("The Cloud project changed before submission.");
                    rememberDraft(outgoing, annotationIds);
                    return handoff.submitWelcome(outgoing, selection, project, sectionDraft.current,
                      confirmedDestination ? cloudDestination(confirmedDestination) : undefined);
                  }} />
              </ConversationHero>
            </div>}
            </WorkerAdmission>
          </div>
        </WorkspaceSummaryLayout>
      </WorkspaceFrame>
      </SubagentWorkspace>
      </DesktopSavedReads>
    </ClientShell>
    </CloudAgentProvider>
    {active && sourcesOpen && <DesktopProjectSources initialPage={sourcesOpen}
      onClose={() => setSourcesOpen(false)}
      onNewProject={name => onOpenLocal({ mode: "new-project", name })}
      onOpenFolder={() => openLocalComposer(true)}
      onCloneUrl={url => onOpenLocal({ mode: "clone-url", url })}
      onOpenGitHub={binding && !sessions.pendingCreation && !sessions.mutating ? openPicker : undefined}
    />}
    {active && pickerOpen && metadataClient && binding ? <PickerModal>
      <AuthorizedRepositoryPicker accountId={binding.accountId} readPort={metadataClient}
        onRestoreGitHubAccess={restoreGitHubAccess}
        onClose={closePicker} onRepoSelect={async (repo, selectedBranch) => {
          invalidateWelcomeHandoff();
          await sessions.selectWorkspace({ repository: { owner: repo.owner.login, name: repo.name }, selectedBranch });
          closePicker();
          await sessions.reload();
        }} />
    </PickerModal> : null}
    <DesktopHostedSettingsDialog build={build} openSetup={openSetup} open={active && settings !== null} active={active}
      onClose={closeSettings} provider={provider.provider} hostedAccount={account}
      client={metadataClient} workspaceClient={workspaceClient} workspaceId={workspaceId}
      initialSection={settings ?? "general"}
      onAddProject={binding && !sessions.pendingCreation && !sessions.mutating ? openPicker : undefined}
      onSessionsChanged={sessions.reload} />
  </>;
}
