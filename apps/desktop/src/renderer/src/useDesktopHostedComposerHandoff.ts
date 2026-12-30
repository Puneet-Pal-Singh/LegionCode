import { useEffect, useMemo, useRef, useState } from "react";
import { isCloudDestinationError, hasSubmissionReceipt, RunIdSchema, type ConversationScope, type HostedWorkspaceSelection } from "@legioncode/sdk";
import { captureHostedNativeDraft, HostedFirstTurnRepositoryMismatchError, type HostedNativeDraft } from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import { HarnessSelectionResponseSchema, type HarnessSelectionResponse, HostedSessionSchema, type HostedSession } from "@repo/platform-protocol";
import { BYOKResolutionSchema, type BYOKResolution } from "@repo/shared-types";
import { hostedLeadSelection } from "./useDesktopHostedLead";
import type { DesktopHostedConversationController } from "./DesktopHostedConversation";
import type { HostedSessionCreationInput } from "./useDesktopHostedSessions";

export type HostedComposerCapturePhase = "creating" | "creation-unconfirmed" | "waiting" |
  "submitting" | "unconfirmed" | "accepted" | "cancelled" | "destination-rejected" | "repository-mismatch";
export interface HostedComposerCapture {
  readonly draft: HostedNativeDraft;
  readonly selection: Readonly<BYOKResolution> | null;
  readonly lead?: HarnessSelectionResponse;
  readonly workspaceId: string | null;
  readonly session: Readonly<HostedSession> | null;
  readonly runId: string | null;
  readonly phase: HostedComposerCapturePhase;
  readonly error: string | null;
  readonly locked: boolean;
  readonly retryable: boolean;
  readonly canStopStartup: boolean;
}
interface Options {
  readonly accountKey: string | null;
  readonly sessions?: readonly HostedSession[];
  readonly accountId?: string | null;
  /** Existing metadata owner must retry/recover its same retained creation request. */
  readonly createSession: (input: HostedSessionCreationInput) => Promise<HostedSession>;
  readonly retrySessionCreation: () => Promise<HostedSession>;
  readonly onAccepted: (capture: HostedComposerCapture) => void;
  readonly onSessionReady?: (session: HostedSession) => void;
}
type Outcome = Awaited<ReturnType<DesktopHostedConversationController["submit"]>>;
interface Capture {
  readonly draft: HostedNativeDraft;
  readonly selection: Readonly<BYOKResolution> | null;
  readonly lead?: HarnessSelectionResponse;
  readonly workspaceId: string | null;
  readonly accountId: string | null;
  readonly fingerprint: string;
  readonly creator: Options["createSession"];
  readonly retryCreator: Options["retrySessionCreation"];
  readonly creationInput: Readonly<HostedSessionCreationInput>;
  readonly navigation: number;
  placeInSection?: (id: string) => void;
  session: HostedSession | null;
  runId: string | null;
  phase: HostedComposerCapturePhase;
  error: string | null;
  automatic: boolean;
  started: boolean;
  accepted: boolean;
  expectedScope: ConversationScope | null;
  original: Promise<Outcome> | null;
  operation: Promise<boolean> | null;
  creation: Promise<boolean> | null;
}
interface Owner {
  readonly key: string | null;
  readonly sessions: Map<string, Capture>;
  welcome: Capture | null;
  navigation: number;
}
const pendingPhases: readonly HostedComposerCapturePhase[] = [
  "creating", "creation-unconfirmed", "waiting", "submitting", "unconfirmed",
];
const locked = (capture: Capture) => capture.original !== null || capture.creation !== null || pendingPhases.includes(capture.phase);
const view = (capture: Capture): HostedComposerCapture => Object.freeze({
  draft: capture.draft, selection: capture.selection, lead: capture.lead, workspaceId: capture.workspaceId,
  session: capture.session, runId: capture.runId, phase: capture.phase,
  error: capture.error, locked: locked(capture),
  canStopStartup: capture.automatic && !capture.started && (capture.phase === "creating" || capture.phase === "waiting"),
  retryable: !capture.accepted && !capture.original && !capture.creation &&
    (capture.phase === "unconfirmed" || capture.phase === "creation-unconfirmed" ||
      (capture.phase === "waiting" && !capture.automatic)),
});
function fingerprint(draft: HostedNativeDraft, selection: BYOKResolution | null, workspaceId: string | null, lead?: HarnessSelectionResponse): string {
  const frozen = captureHostedNativeDraft(draft);
  return JSON.stringify([workspaceId, frozen.id, frozen.prompt, frozen.configuration,
    selection?.providerId, selection?.credentialId, selection?.modelId, lead, frozen.firstTurnRepository ?? null,
    ...(frozen.imageAttachments?.length ? [frozen.imageAttachments] : [])]);
}
function freezeSession(session: HostedSession, workspaceId: string | null, accountId: string | null): { session: HostedSession; runId: string } {
  const saved = HostedSessionSchema.parse(session);
  if ((accountId !== null && saved.userId !== accountId) || saved.workspaceId !== workspaceId || saved.archivedAt !== null) throw new Error("The cloud task does not match the selected repository.");
  return { session: Object.freeze(saved), runId: RunIdSchema.parse(saved.activeRunId ?? saved.latestRunId) };
}

/** Volatile parent-owned draft delivery only. The injected controller owns every runtime command. */
export function useDesktopHostedComposerHandoff(options: Options) {
  const owner = useMemo<Owner>(() => ({ key: options.accountKey, sessions: new Map(), welcome: null, navigation: 0 }), [options.accountKey, options.accountId]);
  const current = useRef(owner);
  const latest = useRef(options);
  current.current = owner;
  latest.current = options;
  const mounted = useRef(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const isCurrent = () => mounted.current && current.current === owner && owner.key !== null;
  const publish = () => { if (isCurrent()) setRevision((value) => value + 1); };
  const requireCurrent = () => { if (!isCurrent()) throw new Error("The hosted account changed. Your original request has not been resent."); };
  const makeCapture = (draft: HostedNativeDraft, selection: BYOKResolution | null, workspaceId: string | null, project?: HostedWorkspaceSelection | null, destination?: HostedSessionCreationInput["destination"], receipt?: HarnessSelectionResponse): Capture => {
    requireCurrent();
    const lead = receipt && Object.freeze(HarnessSelectionResponseSchema.parse(receipt));
    const resolved = selection && BYOKResolutionSchema.parse(selection);
    const frozen = captureHostedNativeDraft(draft);
    const configuration = frozen.configuration;
    const expected = lead && hostedLeadSelection(lead);
    if ((lead && lead.workspaceId !== workspaceId) ||
      JSON.stringify(configuration.harnessSelection) !== JSON.stringify(expected) ||
      (expected?.selection ? resolved !== null :
        !resolved || configuration.providerId !== resolved.providerId || configuration.modelId !== resolved.modelId)) {
      throw new Error("Confirm the repository, provider, model and unchanged prompt before sending.");
    }
    if (resolved?.pricing) Object.freeze(resolved.pricing);
    if (resolved?.quota) Object.freeze(resolved.quota);
    const workspace = project ? Object.freeze({ workspaceId: project.workspaceId, repositoryFullName: project.repository.fullName }) : null;
    return { draft: frozen, selection: resolved && Object.freeze(resolved), lead, workspaceId, accountId: options.accountId ?? null,
      fingerprint: fingerprint(frozen, resolved, workspaceId, lead), creator: options.createSession,
      retryCreator: options.retrySessionCreation,
      creationInput: Object.freeze({ title: frozen.prompt.trim().replace(/\s+/gu, " ").slice(0, 160), mode: configuration.mode!, workspace, destination }),
      navigation: owner.navigation, session: null, runId: null, phase: project !== undefined ? "creating" : "waiting",
      error: null, automatic: project !== undefined, started: false, accepted: false, expectedScope: null,
      original: null, operation: null, creation: null };
  };
  const accept = (capture: Capture) => {
    if (!isCurrent() || capture.accepted || !capture.session) return;
    capture.accepted = true;
    capture.phase = "accepted";
    capture.error = null;
    publish();
    try { latest.current.onAccepted(view(capture)); }
    catch { /* A draft-view failure cannot turn confirmed admission into a retry. */ }
  };
  const releaseAccepted = (capture: Capture) => {
    if (!isCurrent() || !capture.accepted || capture.original || capture.creation) return;
    if (capture.session && owner.sessions.get(capture.session.id) === capture) owner.sessions.delete(capture.session.id);
    if (owner.welcome !== capture) return;
    owner.welcome = null;
  };
  const sameTask = (capture: Capture, session: HostedSession) => Boolean(capture.session &&
    capture.session.id === session.id && capture.session.userId === session.userId &&
    (capture.accountId === null || session.userId === capture.accountId) && capture.workspaceId === session.workspaceId && session.archivedAt === null);
  const scopeMatches = (capture: Capture, scope: ConversationScope | null) => Boolean(scope && capture.session &&
    scope.sessionId === capture.session.id && scope.runId === capture.runId && (capture.workspaceId === null || scope.workspaceId === capture.workspaceId) &&
    (capture.session.threadId === null || scope.threadId === capture.session.threadId));

  const execute = (capture: Capture, controller: DesktopHostedConversationController, session: HostedSession): Promise<boolean> => {
    requireCurrent();
    if (!sameTask(capture, session)) return Promise.reject(new Error("The kept prompt belongs to another cloud task or repository."));
    if (capture.operation) return capture.operation;
    if (capture.accepted) return Promise.resolve(true);
    if (capture.phase === "repository-mismatch") return Promise.resolve(false);
    if (controller.pendingDraft && controller.pendingDraft.id !== capture.draft.id) {
      return Promise.reject(new Error("Confirm this task's earlier prompt before sending another."));
    }
    // Claim this parent invocation before entering the controller. Re-rendering
    // or replacing the welcome view cannot authorize a second automatic call.
    capture.started = true;
    capture.automatic = false;
    capture.phase = "submitting";
    capture.error = null;
    const original = Promise.resolve().then(() => {
      requireCurrent();
      return controller.submit(capture.draft);
    });
    capture.original = original;
    const operation = original.then((outcome) => {
      if (!isCurrent()) return false;
      if (outcome.status === "cancelled" && outcome.admission === "credential-rejected" &&
          !capture.accepted && owner.sessions.get(session.id) === capture) {
        // Keep the editable composer draft. A fresh review must create a new capture.
        owner.sessions.delete(session.id);
        return false;
      }
      if (outcome.scope && scopeMatches(capture, outcome.scope)) capture.expectedScope = outcome.scope;
      if (outcome.status === "accepted" || (outcome.status === "cancelled" && outcome.admission === "accepted")) {
        accept(capture);
      } else if (!capture.accepted) {
        capture.phase = outcome.status === "cancelled" && outcome.admission === "not-dispatched" ? "cancelled" : "unconfirmed";
        capture.error = capture.phase === "cancelled" ? "The prompt was not sent. Your text has been kept."
          : outcome.status === "unconfirmed" ? outcome.message : "Delivery is not confirmed. Read saved status or retry the unchanged prompt.";
        publish();
      }
      return capture.accepted;
    }).catch((error: unknown) => {
      if (isCurrent() && !capture.accepted) {
        capture.phase = error instanceof HostedFirstTurnRepositoryMismatchError ? "repository-mismatch" : "unconfirmed";
        capture.error = error instanceof Error ? error.message : "Delivery could not be confirmed. Your unchanged prompt has been kept.";
        publish();
      }
      return capture.accepted && isCurrent();
    }).finally(() => {
      if (capture.original === original) capture.original = null;
      if (capture.operation === operation) capture.operation = null;
      if (isCurrent()) { publish(); releaseAccepted(capture); }
    });
    capture.operation = operation;
    publish();
    return operation;
  };
  const create = (capture: Capture, retry = false): Promise<boolean> => {
    requireCurrent();
    if (capture.creation) return capture.creation;
    if (capture.session) return Promise.resolve(false);
    capture.phase = "creating";
    capture.error = null;
    const original = Promise.resolve().then(() => {
      requireCurrent();
      return retry ? capture.retryCreator() : capture.creator(capture.creationInput);
    });
    const operation = original.then((session) => {
      if (!isCurrent()) return false;
      const saved = freezeSession(session, capture.workspaceId, capture.accountId);
      capture.session = saved.session;
      capture.runId = saved.runId;
      if (capture.phase !== "cancelled") capture.phase = "waiting";
      owner.sessions.set(saved.session.id, capture);
      capture.placeInSection?.(saved.session.id);
      capture.placeInSection = undefined;
      publish();
      if (capture.automatic && capture.navigation === owner.navigation) {
        try { latest.current.onSessionReady?.(saved.session); }
        catch { /* Task creation is already confirmed; no new creation is authorized. */ }
      }
      return false;
    }).catch((error: unknown) => {
      if (isCurrent()) {
        capture.automatic = false;
        if (isCloudDestinationError(error)) {
          if (capture.phase !== "cancelled") {
            capture.phase = "destination-rejected";
            capture.error = capture.navigation === owner.navigation ? error.message : null;
          }
        } else {
          capture.phase = "creation-unconfirmed";
          capture.error = error instanceof Error ? error.message : "Task creation is unconfirmed. Reload or retry the same creation request.";
        }
        publish();
      }
      return false;
    }).finally(() => {
      if (capture.creation === operation) capture.creation = null;
      publish();
    });
    capture.creation = operation;
    publish();
    return operation;
  };

  // Check both fresh and replayed requests without changing the captured route.
  const bindSubmission = useMemo(() => (client: AppServerClient): AppServerClient => ({
    ...client,
    submitHostedChat: (request, beforeSend, onResponse) => {
      const capture = request.sessionId && owner.sessions.get(request.sessionId);
      if (!capture || capture.draft.id !== request.clientMessageId || capture.runId !== request.runId ||
          !request.identity || (capture.workspaceId !== null && capture.workspaceId !== request.identity.workspaceId) || current.current !== owner)
        throw new Error("The saved prompt does not match this cloud task.");
      const lead = capture.lead;
      if (lead && (lead.sessionId !== request.sessionId || lead.threadId !== request.identity.threadId))
        throw new Error("The selected agent belongs to another thread.");
      const configuration = capture.draft.configuration;
      if (request.handoffContext !== configuration.handoffContext ||
          request.expectedCredentialId !== configuration.expectedCredentialId)
        throw new Error("The reviewed handoff changed after the prompt was captured.");
      if (JSON.stringify(request.harnessSelection) !== JSON.stringify(configuration.harnessSelection))
        throw new Error("The selected agent changed after the prompt was captured.");
      return client.submitHostedChat(request, beforeSend, onResponse);
    },
  }), [owner]);

  return {
    bindSubmission,
    revision,
    canFinishSubmission: (sessionId: string, draftId: string): boolean => {
      if (!isCurrent()) return false;
      const capture = owner.sessions.get(sessionId);
      if (!capture?.original || capture.draft.id !== draftId || capture.phase !== "submitting") return false;
      const saved = latest.current.sessions?.find((item) => item.id === sessionId);
      return Boolean(saved && sameTask(capture, saved) &&
        (saved.activeRunId ?? saved.latestRunId) === capture.runId &&
        (!capture.session?.threadId || capture.session.threadId === saved.threadId));
    },
    submitWelcome: (draft: HostedNativeDraft, selection: BYOKResolution, project: HostedWorkspaceSelection | null,
      placeInSection?: (id: string) => void, destination?: HostedSessionCreationInput["destination"]): Promise<boolean> => {
      requireCurrent();
      const workspaceId = project?.workspaceId ?? null;
      if (project && project.repoId !== project.repository.id) return Promise.reject(new Error("Confirm the selected repository before sending."));
      if (!project && destination) return Promise.reject(new Error("Choose a project to run repository work."));
      const outgoing = { ...draft, firstTurnRepository: project ? {
        workspaceId: project.workspaceId, repositoryId: project.repoId,
        providerRepoId: project.repository.providerRepoId, branch: project.selectedBranch,
      } : undefined };
      const existing = owner.welcome;
      if (existing && locked(existing)) {
        if (existing.fingerprint !== fingerprint(outgoing, selection, workspaceId)) {
          return Promise.reject(new Error("Confirm the unchanged pending cloud prompt before starting another."));
        }
        return existing.creation ?? Promise.resolve(false);
      }
      const capture = makeCapture(outgoing, selection, workspaceId, project, destination);
      capture.placeInSection = placeInSection;
      owner.welcome = capture;
      publish();
      return create(capture);
    },
    submit: (controller: DesktopHostedConversationController, session: HostedSession,
      draft: HostedNativeDraft, selection: BYOKResolution | null, lead?: HarnessSelectionResponse): Promise<boolean> => {
      requireCurrent();
      let capture = owner.sessions.get(session.id);
      if (capture?.phase === "repository-mismatch") return Promise.resolve(false);
      if (capture && locked(capture)) {
        if (capture.fingerprint !== fingerprint({ ...draft, firstTurnRepository: capture.draft.firstTurnRepository }, selection, session.workspaceId, lead)) {
          return Promise.reject(new Error("Retry the unchanged pending prompt before changing its model or text."));
        }
      } else {
        capture = makeCapture(draft, selection, session.workspaceId, undefined, undefined, lead);
        Object.assign(capture, freezeSession(session, session.workspaceId, capture.accountId));
        owner.sessions.set(session.id, capture);
      }
      return execute(capture, controller, session);
    },
    observe: (controller: DesktopHostedConversationController, session: HostedSession): void => {
      if (!isCurrent()) return;
      const capture = owner.sessions.get(session.id);
      if (!capture || !sameTask(capture, session) || controller.workspaceContext?.sessionId !== session.id ||
          controller.workspaceContext.workspaceId !== capture.workspaceId) return;
      if (controller.pendingDraft?.id === capture.draft.id && scopeMatches(capture, controller.scope)) {
        capture.expectedScope ??= controller.scope;
      }
      if (!capture.accepted && capture.expectedScope &&
          hasSubmissionReceipt(controller.canonicalMessages, capture.draft.id, capture.expectedScope)) {
        accept(capture);
        releaseAccepted(capture);
      }
      if (capture.automatic && !capture.started && capture.navigation === owner.navigation &&
          capture.phase === "waiting" && controller.canSubmit && !capture.creation) {
        void execute(capture, controller, session).catch(() => undefined);
      }
    },
    stopStartup: (draftId: string): void => {
      requireCurrent();
      const capture = owner.welcome;
      if (!capture || capture.draft.id !== draftId || !view(capture).canStopStartup) return;
      // Metadata creation can finish after Stop. Preserve the task and draft,
      // but revoke the automatic send before a controller can claim it.
      capture.automatic = false;
      capture.phase = "cancelled";
      capture.error = "Stopped before sending. Your draft has been kept.";
      publish();
    },
    retryUnchanged: (controller: DesktopHostedConversationController, session: HostedSession): Promise<boolean> => {
      requireCurrent();
      const capture = owner.sessions.get(session.id);
      return capture ? execute(capture, controller, session) : Promise.resolve(false);
    },
    retryCreation: (): Promise<boolean> => {
      requireCurrent();
      const capture = owner.welcome;
      if (!capture || capture.session) return Promise.resolve(false);
      capture.automatic = false;
      return create(capture, true);
    },
    captureFor: (sessionId: string | null, workspaceId?: string): HostedComposerCapture | null => {
      if (current.current !== owner || !owner.key) return null;
      const capture = sessionId === null ? owner.welcome : owner.sessions.get(sessionId);
      return capture && (workspaceId === undefined || capture.workspaceId === workspaceId) ? view(capture) : null;
    },
    bindingSessionFor: (session: HostedSession): HostedSession => {
      const capture = owner.sessions.get(session.id);
      return current.current === owner && capture && sameTask(capture, session) && locked(capture)
        ? capture.session! : session;
    },
    dismissDestinationError: (draftId: string) => {
      const capture = owner.welcome;
      if (!isCurrent() || capture?.phase !== "destination-rejected" || capture.draft.id !== draftId) return;
      capture.error = null;
      publish();
    },
    relinquishAutomaticHandoffOnNavigation: (): void => {
      if (!isCurrent()) return;
      owner.navigation += 1;
      if (owner.welcome?.phase === "destination-rejected") owner.welcome.error = null;
      if (owner.welcome) owner.welcome.automatic = false;
    },
  };
}
