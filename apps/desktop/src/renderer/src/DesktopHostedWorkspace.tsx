import { useDesktopBrowserDraft, type BrowserDraftBinding } from "./DesktopBrowserDraft";
import {
  AuthorizedRepositoryPicker, ChatErrorNotice, ClientShell, CloudAgentProvider, ComposerWorkspaceBar,
  ConversationHero, EnvironmentSummaryMenu, PickerModal, ThreadSidebar,
  WorkspaceFrame, WorkspaceReviewControls, WorkspaceSummaryLayout, WorkspaceTopBar,
  clampRightSidebarWidth, getInitialRightSidebarWidth,
  useChatImageAttachmentDraft, type ChatImageAttachmentDraftBinding, type HostedNativeDraft, type SettingsSection,
} from "@legioncode/client-ui";
import { projectSidebarTerminalTurn, projectThreadSidebar, RunIdSchema } from "@legioncode/sdk";
import { ThreadIdSchema, type HostedSessionPullRequestsResponse } from "@repo/platform-protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BYOKResolution } from "@repo/shared-types";
import type { DesktopBuildInfo } from "../../shared/desktop-api";
import { createHostedDesktopClient } from "./createHostedDesktopClient";
import { DesktopHostedComposer, type DesktopHostedComposerDraft } from "./DesktopHostedComposer";
import {
  DesktopHostedConversation, useDesktopHostedSavedReviewCustody, type DesktopHostedReviewTurn,
} from "./DesktopHostedConversation";
import { DesktopHostedRightPanel } from "./DesktopHostedRightPanel";
import { useDesktopHostedInputQueueCustody } from "./DesktopHostedInputQueue";
import { DesktopHostedSettingsDialog } from "./DesktopHostedSettingsDialog";
import type { DesktopHostedAccountControls } from "./useDesktopHostedAccount";
import { useDesktopHostedComposerHandoff } from "./useDesktopHostedComposerHandoff";
import { useDesktopHostedProviderSettings } from "./useDesktopHostedProviderSettings";
import { useDesktopHostedSessions } from "./useDesktopHostedSessions";

const emptyDraft: DesktopHostedComposerDraft = { input: "", mode: "build", productMode: "ask_always" };

/** Hosted metadata and SDK commands adapt the same shared workspace used by Web. */
export function DesktopHostedWorkspace({ active, build, account, onPlacementChange }: {
  active: boolean;
  build: DesktopBuildInfo;
  account: DesktopHostedAccountControls;
  onPlacementChange: (placement: "local" | "cloud") => void;
}) {
  const snapshot = account.snapshot;
  const accountId = snapshot?.state === "signed_in" ? snapshot.account?.id ?? null : null;
  const target = snapshot?.target ?? null;
  const generation = snapshot?.generation ?? null;
  const binding = useMemo(() => accountId && target && generation !== null
    ? { target, accountId, generation } : null, [target, accountId, generation]);
  const accountKey = binding ? JSON.stringify([binding.target, binding.accountId, binding.generation]) : null;
  const inputQueueCustody = useDesktopHostedInputQueueCustody(accountKey);
  const savedReviewCustody = useDesktopHostedSavedReviewCustody(accountKey);
  // Account-wide metadata must not depend on the selected workspace or reset its own hook.
  const metadataClient = useMemo(() => binding
    ? createHostedDesktopClient(binding, { clientVersion: build.version }) : null,
  [binding, build.version]);
  const sessions = useDesktopHostedSessions({ client: metadataClient, account: snapshot, enabled: Boolean(binding), active });
  const [drafts, setDrafts] = useState<Record<string, DesktopHostedComposerDraft>>({});
  const [selections, setSelections] = useState<Record<string, BYOKResolution>>({});
  const draftRevisions = useRef(new Map<string, number>());
  const submittedDrafts = useRef(new Map<string, { key: string; revision: number;
    images: readonly string[]; imageDraft: ChatImageAttachmentDraftBinding;
    input: string; annotationIds: readonly string[]; browserDraft: BrowserDraftBinding;
    moveBrowserDraft: (from: string, to: string) => void }>());
  const submittedOwner = useRef(accountKey);
  if (submittedOwner.current !== accountKey) {
    submittedDrafts.current.clear();
    submittedOwner.current = accountKey;
  }
  const draftKeyFor = (sessionId: string | null, workspaceId: string | null) =>
    JSON.stringify([accountKey, sessionId ?? "welcome", sessionId ? null : workspaceId]);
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
  const workspaceId = session?.workspaceId ?? sessions.workspaceSelection?.workspaceId ?? null;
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
  const initialSelection = captured?.selection ?? selections[draftKey];
  const workspaceClient = useMemo(() => binding && workspaceId
    ? createHostedDesktopClient({ ...binding, expectedWorkspaceId: workspaceId }, { clientVersion: build.version }) : null,
  [binding, workspaceId, build.version]);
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
  const provider = useDesktopHostedProviderSettings({ client: workspaceClient,
    binding: binding && workspaceId ? { ...binding, workspaceId,
      ...(runId ? { runId } : {}), ...(session ? { sessionId: session.id } : {}) } : null,
    enabled: Boolean(binding && workspaceId), viewActive: active, initialSelection });
  const [sidebarOpen, setSidebarOpen] = useState(() => !window.matchMedia("(max-width: 1023px)").matches);
  const [rightOpen, setRightOpen] = useState(false);
  const [rightWidth, setRightWidth] = useState(() => getInitialRightSidebarWidth(window.innerWidth));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [settings, setSettings] = useState<SettingsSection | null>(null);
  const [review, setReview] = useState<{ view: object; value: DesktopHostedReviewTurn } | null>(null);
  const [latestSavedReview, setLatestSavedReview] = useState<typeof review>(null);
  const [actionError, setActionError] = useState<string | null>(null);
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
  const rememberLatestReview = useCallback((value: DesktopHostedReviewTurn | null) => {
    if (current.current.reviewView === reviewView) setLatestSavedReview(value ? { view: reviewView, value } : null);
  }, [reviewView]);
  const openSavedReview = (value: DesktopHostedReviewTurn) => {
    if (!current.current.active || current.current.reviewView !== reviewView) return;
    setReview({ view: reviewView, value });
    setRightOpen(true);
  };
  const projectName = session
    ? sessions.workspaceContext?.repository?.name ?? session.repository?.split("/").at(-1) ?? "Cloud project"
    : sessions.workspaceSelection?.workspaceName;
  const branch = session ? sessions.workspaceContext?.runBranch ?? captured?.draft.firstTurnRepository?.branch ?? sessions.workspaceContext?.selectedBranch ?? ""
    : sessions.workspaceSelection?.selectedBranch ?? "";
  const sidebarModel = useMemo(() => projectThreadSidebar({
    state: sessions.loading ? { status: "loading" } : { status: "ready" },
    workspaces: sessions.workspaces.map((item) => ({ workspaceId: null,
      workspaceSelectionId: item.workspace.id, label: item.workspace.name, placement: "hosted" as const })),
    threads: sessions.sessions.map((item) => ({
      selectionId: item.id, threadId: ThreadIdSchema.safeParse(item.threadId).success ? ThreadIdSchema.parse(item.threadId) : null,
      workspaceId: null, workspaceSelectionId: item.workspaceId ?? "hosted-projectless",
      title: item.title, updatedAt: item.updatedAt, pinnedAt: item.pinnedAt, archivedAt: item.archivedAt,
      displayStatus: item.status, isUnread: Boolean(item.lastTerminalTurnId && item.lastTerminalTurnId !== item.lastAcknowledgedTerminalTurnId),
      activityRun: item.status === "running" && item.waitingForInputTurnId
        ? { id: item.waitingForInputTurnId, needsInput: true }
        : projectSidebarTerminalTurn(item.lastTerminalTurn),
      activityReview: item.activityReview,
    })), selectedSelectionId: session?.id ?? null,
  }), [sessions.loading, sessions.workspaces, sessions.sessions, session?.id]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 1023px)");
    const close = () => { if (query.matches) setSidebarOpen(false); };
    query.addEventListener("change", close);
    return () => query.removeEventListener("change", close);
  }, []);
  useEffect(() => { setSettings(null); setPickerOpen(false); setActionError(null); }, [accountKey]);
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
  const createNewChat = (selectedWorkspaceId?: string) => navigate(() => {
    if (selectedWorkspaceId && selectedWorkspaceId !== sessions.workspaceSelection?.workspaceId) {
      const item = sessions.workspaces.find((entry) => entry.workspace.id === selectedWorkspaceId);
      if (item) void perform(() => sessions.selectWorkspace({ repository: {
        owner: item.repository.owner, name: item.repository.name }, selectedBranch: item.workspace.lastSelectedBranch }));
    } else sessions.selectNewChat();
  });
  const openPicker = () => {
    if (!binding || sessions.pendingCreation || sessions.mutating) return;
    if (!snapshot?.account?.githubScopes?.some(scope => scope === "repo" || scope === "public_repo")) {
      setSettings("git");
      return;
    }
    setPickerOpen(true);
  };
  const renderWorkspaceBar = () => <ComposerWorkspaceBar scopeKey={viewKey}
    project={{ label: projectName ?? "Choose project", onOpen: openPicker,
      unavailableReason: !binding ? "Connect your hosted account to choose a project."
        : sessions.pendingCreation ? "Confirm the pending task before changing projects." : undefined }}
    localMachine={{ name: build.machineName, platformLabel: build.platform === "darwin" ? "This Mac" : "This computer" }}
    placement="cloud" placementOptions={[{ value: "local" }, { value: "cloud" }]}
    onPlacementChange={onPlacementChange}
    disabledReason={!active ? "This view is not active." : undefined} />;
  const draft = drafts[draftKey] ?? (captured && captured.phase !== "accepted" ? {
    input: submittedDrafts.current.get(captured.draft.id)?.input ?? captured.draft.prompt, mode: captured.draft.configuration.mode ?? "build",
    productMode: captured.draft.configuration.productMode ?? "ask_always",
    reasoningEffort: captured.draft.configuration.reasoningEffort,
  } : emptyDraft);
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
  const observe = useCallback((controller: Parameters<typeof handoff.observe>[0] | null) => {
    if (!controller || !actualSession) return;
    handoff.observe(controller, actualSession);
    const projection = controller.activeProjection;
    if (!projection || projection.lastSequence === 0 || !controller.scope) return;
    const key = JSON.stringify([actualSession.id, controller.scope.turnId, Boolean(projection.terminal)]);
    if (metadataReads.current.owner !== accountKey || metadataReads.current.seen.has(key)) return;
    metadataReads.current.seen.add(key);
    void sessions.reload();
  }, [handoff.observe, actualSession, accountKey, sessions.reload]);
  const cloudError = sessions.error ?? (sidebarOpen ? null : actionError);

  return <>
    <CloudAgentProvider sessionId={session?.id} client={active ? workspaceClient : null} workspaceId={workspaceId}>
    <ClientShell>
      <WorkspaceFrame className="desktop-workspace-frame" sidebarOpen={active && sidebarOpen}
        onSidebarOpenChange={setSidebarOpen}
        sidebar={<ThreadSidebar model={sidebarModel} visible={active && sidebarOpen} width={320}
          collapsibleProjects retainWorkspaceGroups
          mutationError={actionError === sessions.error ? undefined : actionError ?? undefined}
          onSelect={(id) => navigate(() => sessions.selectSession(id))}
          onCreate={binding ? createNewChat : undefined}
          onAddWorkspace={binding ? openPicker : undefined}
          onRenameSession={async (id, title) => { await sessions.renameSession(id, title); }}
          onPin={(id) => perform(() => sessions.pinSession(id))}
          onUnpin={(id) => perform(() => sessions.unpinSession(id))}
          onArchive={(id) => perform(() => sessions.archiveSession(id))}
          onUnarchive={(id) => perform(() => sessions.unarchiveSession(id))}
          onActivityReview={sessions.setActivityReview}
          threadMutationUnavailableReason={() => !binding ? "Connect your hosted account first."
            : sessions.mutating ? "Wait for the current task change to finish." : undefined}
          pullRequestUnavailableReason="Open the task to see its pull requests."
          onOpenSettings={(section = "general") => { closeCompactSidebar(); setSettings(section); }}
          onClose={() => setSidebarOpen(false)} />}
        topBar={<WorkspaceTopBar title={session?.title ?? "New task"} actions={<>
          {active && session && runId ? <EnvironmentSummaryMenu enableKeyboardShortcut key={draftKey} repo={branch ? { default_branch: branch } : null}
            onOpenEnvironment={() => setSettings("environment")}
            branch={branch} readOnlyBranch changedFileCount={summaryReview?.files.length}
            onOpenChanges={summaryReview ? () => openSavedReview(summaryReview) : undefined}
            pullRequestResult={pullRequestResult}
            onRetryPullRequests={() => setPullRequestRevision((revision) => revision + 1)} /> : null}
          {!rightOpen ? <WorkspaceReviewControls onToggleRightSidebar={() => setRightOpen(true)} /> : null}
        </>} />}
        rightPanel={active ? <DesktopHostedRightPanel browserDraft={browserDrafts.draft} browserImageDraft={binding ? imageDraft : undefined} review={summaryReview} selectedTurn={selectedReview !== null}
          onLatestTurn={() => setReview(null)} visible={rightOpen}
          onClose={() => setRightOpen(false)}
          onShow={() => setRightOpen(true)}
          onResize={(width) => setRightWidth(clampRightSidebarWidth(width))} /> : undefined}
        rightPanelVisible={rightOpen} rightPanelWidth={rightWidth} rightPanelLabel="Right sidebar">
        <WorkspaceSummaryLayout>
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
                actionLabel="New task" onOpen={() => createNewChat()} /> : captured?.error && captured.phase !== "creation-unconfirmed"
                ? <ChatErrorNotice message={captured.error} remediation="The unchanged message is retained. Confirm delivery before sending another prompt."
                  actionLabel="Reload cloud tasks" onOpen={() => void sessions.reload()} /> : null}
            </div>
            {binding && workspaceClient && session && runId ? <DesktopHostedConversation
              key={JSON.stringify([accountKey, session.id, workspaceId, runId])}
              canFinishSubmission={handoff.canFinishSubmission}
              client={workspaceClient} binding={binding} session={session} runId={runId}
              inputQueueCustody={inputQueueCustody}
              savedReviewCustody={savedReviewCustody}
              active={active} projectName={projectName} onControllerReady={observe}
              onAcceptedDraft={(outgoing) => {
                if (current.current.accountKey !== accountKey) return;
                settleAcceptedDraft(outgoing);
              }}
              onSessionRefresh={sessions.reload}
              onPullRequestPublished={refreshPublishedPullRequests}
              onReviewTurn={openSavedReview}
              onLatestSavedReview={rememberLatestReview}
              renderComposer={({ layout, controller, approvalVisible, queuePanel, pendingDelivery, onFollowUpSubmit, canFollowUp }) => <>
                {queuePanel}
                {!controller.isSubmitting && captured?.retryable ? <ChatErrorNotice message={captured.phase === "waiting"
                  ? "Your kept message is ready to send." : "The last message's delivery is not confirmed."}
                  remediation="Retry only the unchanged message, or reload its saved status."
                  actionLabel="Retry unchanged message" onOpen={() => void handoff.retryUnchanged(controller, session)} /> : null}
                <DesktopHostedComposer draft={draft} imageDraft={imageDraft} browserDraft={browserDrafts.draft} onDraftChange={changeDraft} controls={provider}
                  scopeKey={viewKey} active={active} layout={layout} isHidden={approvalVisible}
                  workspaceBar={layout === "hero" ? renderWorkspaceBar() : undefined}
                  configurationLocked={Boolean(captured?.locked || controller.pendingDraft || pendingDelivery)}
                  busy={controller.isSubmitting || controller.isStopping || controller.canStop} canStop={controller.canStop} onStop={controller.stop}
                  onConnectProvider={connectProvider} onManageAgents={manageAgents} onManageModels={manageModels}
                  unavailableReason={pendingDelivery ? "Confirm the unchanged queued input before sending another."
                    : captured?.phase === "repository-mismatch" ? "Start a new task for the selected repository and branch."
                      : !controller.canSubmit && !canFollowUp ? "Read the current cloud task's saved status before sending." : undefined}
                  onFollowUpSubmit={canFollowUp ? (outgoing, selection, delivery, annotationIds) => {
                    rememberDraft(outgoing, annotationIds);
                    return onFollowUpSubmit(outgoing, selection, delivery);
                  } : undefined}
                  onSubmit={(outgoing, selection, annotationIds) => {
                    rememberDraft(outgoing, annotationIds);
                    setSelections((previous) => ({ ...previous, [draftKey]: selection }));
                    return handoff.submit(controller, session, outgoing, selection);
                  }} />
              </>} /> : <div className="flex min-h-0 min-w-0 flex-1 overflow-y-auto px-3 py-3 sm:px-6 sm:py-4">
              <ConversationHero projectName={projectName} showProjectChip={false} onProjectClick={openPicker}>
                <DesktopHostedComposer draft={draft} imageDraft={imageDraft} browserDraft={browserDrafts.draft} onDraftChange={changeDraft} controls={provider}
                  active={active} scopeKey={viewKey} layout="hero" workspaceBar={renderWorkspaceBar()}
                  configurationLocked={sessions.pendingCreation} busy={sessions.mutating} canStop={false}
                  onConnectProvider={connectProvider} onManageAgents={manageAgents} onManageModels={manageModels}
                  unavailableReason={!binding ? "Connect your hosted account before sending."
                    : session ? "This saved task needs a valid hosted run. Choose another task or start a new chat."
                    : !workspaceId ? "Choose a hosted project before sending."
                      : sessions.pendingCreation ? "Confirm the pending cloud task before sending again." : undefined}
                  onSubmit={(outgoing, selection, annotationIds) => {
                    if (!project || session || !current.current.active || current.current.welcomeComposerKey !== welcomeComposerKey ||
                        welcomeNavigation.current !== renderedWelcomeNavigation) return Promise.resolve(false);
                    rememberDraft(outgoing, annotationIds);
                    setSelections((previous) => ({ ...previous, [draftKey]: selection }));
                    return handoff.submitWelcome(outgoing, selection, project);
                  }} />
              </ConversationHero>
            </div>}
          </div>
        </WorkspaceSummaryLayout>
      </WorkspaceFrame>
    </ClientShell>
    </CloudAgentProvider>
    {active && pickerOpen && metadataClient && binding ? <PickerModal>
      <AuthorizedRepositoryPicker accountId={binding.accountId} readPort={metadataClient}
        onManageGitHubAccess={() => { setPickerOpen(false); void account.perform("reauthorize"); }}
        onClose={() => setPickerOpen(false)} onRepoSelect={async (repo, selectedBranch) => {
          invalidateWelcomeHandoff();
          await sessions.selectWorkspace({ repository: { owner: repo.owner.login, name: repo.name }, selectedBranch });
          setPickerOpen(false);
          await sessions.reload();
        }} />
    </PickerModal> : null}
    <DesktopHostedSettingsDialog open={active && settings !== null} active={active}
      onClose={() => setSettings(null)} provider={provider.provider} hostedAccount={account}
      client={metadataClient} workspaceClient={workspaceClient} workspaceId={workspaceId}
      initialSection={settings ?? "general"}
      onAddProject={binding && !sessions.pendingCreation && !sessions.mutating ? openPicker : undefined}
      onSessionsChanged={sessions.reload} />
  </>;
}
