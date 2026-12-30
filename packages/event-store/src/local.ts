import { localSkillPackages } from "./local-skill-packages.js";
import { localSkillPreferences } from "./local-skill-preferences.js";
import { readLocalThreadUserHistory, type LocalThreadUserHistoryInput, type LocalThreadUserHistoryPage } from "./local-thread-user-history.js";
import { platformFingerprint } from "./local-platform-fingerprint.js";
import { LocalThreadInputRepository, type LocalQueuedInputStart } from "./thread-inputs/LocalThreadInputRepository.js";
import { ThreadInputConflictError } from "./thread-inputs/errors.js";
import type { ThreadInputRepository } from "./thread-inputs/types.js";
import { LocalWorkspaceProjectRecords } from "./local-workspace-projects.js";
import { LocalWorkspaceGrantRecords } from "./local-workspace-grants.js";
import { GIT_IDENTITY_CHANGED, isLegacyGitMismatch, parseStoredGrant, type LocalFilesystemWorkspaceIdentity, type StoredLocalWorkspaceGrant } from "./local-workspace-grant.js";
export type { LocalFilesystemWorkspaceIdentity, StoredLocalWorkspaceGrant } from "./local-workspace-grant.js";
import { readLocalPlatformThreadActivity, type LocalThreadRuntimeScope, type LocalThreadRuntimeSummary } from "./local-thread-runtime-summary.js";
import { LocalThreadReads } from "./local-thread-reads.js";
import { hasLocalApprovalGrant, type LocalApprovalGrantQuery } from "./local-approval-grants.js";
import { readLocalOwnedThread } from "./local-thread-ownership.js";
import { LocalHarnessControlPlane, LocalHarnessControlPlaneError, type LocalHarnessControlPlanePort } from "./local/harness-control-plane.js";
import { LocalHarnessObservationCommitPort } from "./local/harness-observation-port.js";
import { LocalReviewTasks } from "./local-review-tasks.js";
import { LocalChildResults } from "./local-child-results.js";
export type { LocalChildResultArtifact, LocalChildResultBinding, LocalChildResultInput } from "./local-child-result-types.js";
export type { LocalTurnArtifactScope } from "./local-turn-artifact-scope.js";
import type { StoredHarnessSelection } from "./local/harness-bindings.js";
import { initializeLocalHarnessBindings, validateLocalHarnessBindings, HarnessPersistenceError, LocalHarnessBindingRepository, type HarnessBindingRepository } from "./local/harness-bindings.js";
import Database from "better-sqlite3";
import { LocalProviderPreferencesRecords } from "./local-provider-preferences.js";
import { LOCAL_FOLDER_PROFILE_MARKER, LOCAL_FOLDER_PROFILE_VERSION, LocalTurnAdmissions, type LocalFolderAnchor } from "./local-turn-admissions.js";
import type { TurnAdmission } from "@repo/platform-protocol/conversation";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import {
  EVENT_SCHEMA_VERSION,
  EventCursorSchema,
  EventScopeSchema,
  PlatformEventSchema,
  ProviderIdSchema,
  type EventCursor,
  type EventId,
  type PlatformEvent,
  type ProviderId,
  type TurnId,
  type UserId,
  type WorkspaceId,
  type LocalWorkspaceProject,
} from "@repo/platform-protocol";
import {
  LifecycleEventSchema,
  type LifecycleEvent,
} from "@repo/platform-protocol/lifecycle";
import { z } from "zod";
import { createHash } from "node:crypto";
import { TurnIdSchema, type HarnessSelection } from "@repo/platform-protocol";
import { EventStoreError, LocalPersistenceError } from "./errors.js";
import { createStableEventFingerprint } from "./fingerprint.js";
import { withLiveLifecycleReads } from "./live-lifecycle-store.js";
import { LifecycleReplayPage } from "./lifecycle-replay-page.js";
import { createLocalTurnArtifactStore, validateLocalTurnArtifacts } from "./local-turn-artifacts.js";
import type {
  AppendEventInput,
  EventStore,
  EventStoreClock,
  EventStoreIdGenerator,
  ReplayEventsInput,
  ReplayEventsResult,
} from "./types.js";
import type {
  LifecycleEventStore,
  ReplayLifecycleEventsInput,
  ReplayLifecycleEventsResult,
} from "./lifecycle-types.js";

const DATABASE_NAME = "local-events.sqlite";
const SCHEMA_VERSION = 2;
export type { LocalFolderAnchor } from "./local-turn-admissions.js";
function supportedSchemaVersion(value: string | undefined): boolean {
  return value === "1" || value === String(SCHEMA_VERSION) || value === LOCAL_FOLDER_PROFILE_VERSION;
}
const MAX_REPLAY_LIMIT = 1_000;
const PROVIDER_SELECTION_METADATA_KEY = "provider_selection_v1";
const ProviderSelectionSchema = z.object({
  version: z.literal(1),
  providerId: ProviderIdSchema,
  modelId: z.string().min(1).max(256).refine((value) => value.trim() === value),
}).strict();

const LegacyPlatformFileSchema = z.object({
  version: z.literal(1),
  events: z.array(z.unknown()),
}).strict();
export interface LocalPersistenceOptions {
  readonly storageDirectory: string;
  readonly clock?: EventStoreClock;
  readonly idGenerator?: EventStoreIdGenerator;
}

const systemClock: EventStoreClock = { now: () => new Date().toISOString() };
const systemIdGenerator: EventStoreIdGenerator = {
  nextEventId: () => `evt_${randomUUID()}` as EventId,
  nextCursor: () => `cursor_${randomUUID()}` as EventCursor,
};

type EventRow = {
  event_json: string;
  fingerprint: string;
  family: "platform" | "lifecycle";
  stream_id: string;
  stream_type: string;
  event_id: string;
  thread_id: string;
  turn_id: string | null;
  sequence: number;
  cursor: string | null;
  idempotency_key: string;
};

/**
 * One process-owned SQLite writer for all local durable product records.
 * Construction performs validation and one-time legacy migration synchronously,
 * before the local App Server can announce readiness.
 */
export class LocalPersistence {
  readonly events: EventStore & { listAll(threadId?: PlatformEvent["threadId"]): Promise<readonly PlatformEvent[]> };
  readonly lifecycleEvents: LifecycleEventStore;
  readonly reviewTasks: LocalReviewTasks;
  readonly childResults: LocalChildResults;
  private readonly appendHarnessLifecycle: (event: LifecycleEvent) => LifecycleEvent;
  readonly threadInputs: ThreadInputRepository & {
    admitSideChat(...args: Parameters<LocalThreadInputRepository["admitSideChat"]>): Promise<ReturnType<LocalThreadInputRepository["admitSideChat"]>>;
    reserveQueuedStart(input: LocalQueuedInputStart): Promise<ReturnType<LocalThreadInputRepository["reserveQueuedStart"]>>;
    readForMedia: LocalThreadInputRepository["readForMedia"];
    listAcceptedForTurn: LocalThreadInputRepository["listAcceptedForTurn"];
  };
  readonly environmentId: string;
  readonly harnessBindings: HarnessBindingRepository;
  readonly readAttachmentRetirement: LocalHarnessBindingRepository["readAttachmentRetirement"];
  readonly retireHarnessAttachment: (input: Parameters<LocalHarnessBindingRepository["retireHarnessAttachment"]>[0]) => Promise<void>;
  readonly readThreadUserHistory: (input: LocalThreadUserHistoryInput) => Promise<LocalThreadUserHistoryPage>;
  readonly turnArtifacts: ReturnType<typeof createLocalTurnArtifactStore>;
  readonly turnAdmissions: {
    admitReviewChild(...args: Parameters<LocalTurnAdmissions["admitReviewChild"]>): Promise<ReturnType<LocalTurnAdmissions["admitReviewChild"]>>;
    admit(candidate: TurnAdmission, credentialAcquisition?: Parameters<LocalTurnAdmissions["admit"]>[1], folderAnchor?: LocalFolderAnchor): Promise<{ admission: TurnAdmission; newlyAdmitted: boolean }>;
    readFolderAnchor(turnId: TurnAdmission["turn"]["id"]): Promise<LocalFolderAnchor | null>;
    hasFolderClosure(turnId: TurnAdmission["turn"]["id"]): Promise<boolean>;
    recordFolderClosure(...args: Parameters<LocalTurnAdmissions["recordFolderClosure"]>): Promise<void>;
    readCredentialAcquisition: (...args: Parameters<LocalTurnAdmissions["readCredentialAcquisition"]>) => Promise<Awaited<ReturnType<LocalTurnAdmissions["readCredentialAcquisition"]>>>;
    matchesCredentialAcquisition: (...args: Parameters<LocalTurnAdmissions["matchesCredentialAcquisition"]>) => Promise<Awaited<ReturnType<LocalTurnAdmissions["matchesCredentialAcquisition"]>>>;
    findByRequest(threadId: string, clientRequestId: string): Promise<TurnAdmission | null>;
    getByTurn(turnId: string): Promise<TurnAdmission | null>;
    hasMatchingInChatGrant(scope: LocalApprovalGrantQuery): Promise<boolean>;
    readThreadSummary(scope: LocalThreadRuntimeScope): Promise<LocalThreadRuntimeSummary | null>;
    readThreadActivity(scope: LocalThreadRuntimeScope): Promise<ReturnType<LocalTurnAdmissions["readThreadActivity"]>>;
    listForRecovery(input: { afterCursor: EventCursor | null; limit: number }): Promise<{
      admissions: readonly TurnAdmission[]; nextCursor: EventCursor | null;
    }>;
    listByThread(input: { threadId: string; afterCursor: EventCursor | null; limit: number; latest?: boolean; maxBytes?: number }): Promise<{
      admissions: readonly TurnAdmission[]; nextCursor: EventCursor | null; hasEarlier?: boolean;
    }>;
  };
  readonly workspaceGrants: {
    readonly gitIdentityChangedReason: string;
    isLegacyGitMismatch(value: StoredLocalWorkspaceGrant): boolean;
    read(workspaceId?: WorkspaceId): Promise<StoredLocalWorkspaceGrant | null>;
    list(): Promise<readonly StoredLocalWorkspaceGrant[]>;
    write(value: StoredLocalWorkspaceGrant, select?: boolean, remounted?: Extract<StoredLocalWorkspaceGrant, { version: 2 | 3 }>): Promise<void>;
    select(workspaceId: WorkspaceId): Promise<void>;
    clear(workspaceId?: WorkspaceId): Promise<void>;
    listProjects(): Promise<LocalWorkspaceProject[]>;
    findKnownWorkspaceId(identity: string | LocalFilesystemWorkspaceIdentity): Promise<WorkspaceId | null>;
    rememberValidatedCurrent(value: Extract<StoredLocalWorkspaceGrant, { version: 2 | 3 }>): Promise<void>;
    rememberUnlinked(workspaceIds: readonly WorkspaceId[]): Promise<void>;
    hideProject(workspaceId: WorkspaceId): Promise<void>;
  };
  readonly providerSelection: {
    read(): Promise<{ readonly providerId: ProviderId; readonly modelId: string } | null>;
    write(value: { readonly providerId: ProviderId; readonly modelId: string }): Promise<void>;
    clear(): Promise<void>;
  };

  /** Validate the review target in the same SQLite write transaction as the metadata append. */
  appendThreadActivityReview(scope: LocalThreadRuntimeScope, terminalTurnId: TurnId, settled: boolean): boolean {
    return this.guardStorage(() => this.database.transaction(() => {
      const admissions = this.admissions;
      if (!admissions) throw new LocalPersistenceError("unavailable", "Local activity reviews are unavailable");
      const thread = readLocalOwnedThread(this.database, scope, false);
      const activity = admissions.readThreadActivity(scope)?.activity ?? readLocalPlatformThreadActivity(this.database, scope);
      if (thread.status === "archived" || !activity || !("outcome" in activity) || activity.turnId !== terminalTurnId) return false;
      this.appendPlatformWithin({
        threadId: thread.id,
        workspaceId: thread.workspaceId,
        runId: null,
        scopeType: "thread",
        scopeId: thread.id,
        type: "thread.activity_review.updated",
        payload: { terminalTurnId, settledAt: settled ? this.clock.now() : null },
        idempotencyKey: `thread-activity-review:${thread.id}:${randomUUID()}`,
        producer: { kind: "control_plane", id: "local-app-server" },
        schemaVersion: EVENT_SCHEMA_VERSION,
      });
      return true;
    }).immediate());
  }

  createHarnessControlPlane(userId: UserId): LocalHarnessControlPlanePort {
    return new LocalHarnessControlPlane(this.database, { environmentId: this.environmentId, userId });
  }

  // Track only the scope and source IDs. A prepared prompt is not proof of
  // delivery. Advance coverage only in the terminal lifecycle transaction.
  prepareContext(selection: HarnessSelection, sources: string[], resume?: string) {
    const { environmentId, workspaceGrantId, threadId, userId, instanceId, connectionId,
      authOwnerGeneration, modelId, policyId, policyRevision } = selection;
    const destination = createHash("sha256").update(JSON.stringify([environmentId, workspaceGrantId,
      threadId, userId, instanceId, connectionId, authOwnerGeneration, modelId, policyId, policyRevision])).digest("hex");
    const covered = z.array(TurnIdSchema).max(8).parse([...new Set(sources)]);
    this.guardStorage(() => this.database.prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
      .run("context-v1:" + selection.runAttemptId, JSON.stringify({
        destination, covered, turn: selection.turnId, resume,
        mode: resume ? "native" : covered.length ? "reconstructed" : "fresh", state: "prepared",
      })));
  }

  createHarnessObservationCommitPort(selection:StoredHarnessSelection) {
    const port=new LocalHarnessObservationCommitPort(this.database,this.appendHarnessLifecycle,selection);
    return {
      recover:(session:Parameters<typeof port.recover>[0])=>this.guardHarnessStorage(()=>port.recover(session)),
      claimReply:(origin:Parameters<typeof port.claimReply>[0])=>this.guardHarnessStorage(()=>port.claimReply(origin)),
      lookup:(observation:Parameters<typeof port.lookup>[0])=>this.guardHarnessStorage(()=>port.lookup(observation)),
      commit:(input:Parameters<typeof port.commit>[0])=>this.guardHarnessStorage(()=>port.commit(input)),
    };
  }
  readonly skillPackages: ReturnType<typeof localSkillPackages>;
  readonly skillPreferences: ReturnType<typeof localSkillPreferences>;
  readonly providerPreferences: {
    read(workspaceId: WorkspaceId): Promise<unknown | null>;
    write(workspaceId: WorkspaceId, preferences: unknown): Promise<void>;
    readProfileVisibility(): Promise<Record<string, string[]>>;
    writeProfileVisibility(visibleModelIds: Record<string, string[]>): Promise<void>;
  };

  private readonly database!: Database.Database;
  private lifecycleReplayStatement?: Database.Statement;
  private lifecycleKeyStatement?: Database.Statement;
  private lifecycleTailStatement?: Database.Statement;
  private insertEventStatement?: Database.Statement;
  private readonly storageDirectory: string;
  private readonly clock: EventStoreClock;
  private readonly idGenerator: EventStoreIdGenerator;
  private closed = false;
  private admissions?: LocalTurnAdmissions;
  private readonly threadReads: LocalThreadReads;
  private inputQueue?: LocalThreadInputRepository;

  constructor(options: LocalPersistenceOptions) {
    if (!isAbsolute(options.storageDirectory) || options.storageDirectory.includes("\0")) {
      throw new LocalPersistenceError("unavailable", "Local persistence requires an absolute storage directory");
    }
    this.storageDirectory = options.storageDirectory;
    this.clock = options.clock ?? systemClock;
    this.idGenerator = options.idGenerator ?? systemIdGenerator;
    try {
      mkdirSync(this.storageDirectory, { recursive: true, mode: 0o700 });
      const databasePath = join(this.storageDirectory, DATABASE_NAME);
      const existed = existsSync(databasePath);
      this.assertRecoveryEvidenceBeforeOpen(databasePath, existed);
      this.database = new Database(databasePath, { timeout: 0 });
      if (!existed) chmodSync(databasePath, 0o600);
      this.assertArchiveMarkerInOpenDatabase();
      let validatedRevision: string | undefined;
      if (existed) {
        validatedRevision = this.validateExistingDatabaseBeforeMutation();
        const hasMetadata = this.database.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='metadata'").get();
        if (hasMetadata) {
          validateLocalHarnessBindings(this.database);
          this.readEnvironmentId();
        }
      }
      this.configureAndAcquireExclusiveLock();
      this.createSchemaIfNew();
      this.migrateOrValidate();
      // Preflight already verified every row. Only reuse it on this connection
      // after exclusive lock acquisition, with no intervening writes or migration.
      if (validatedRevision === undefined || validatedRevision !== this.databaseRevision()) {
        this.checkIntegrity();
        this.validateDatabase();
      }
      this.turnArtifacts = createLocalTurnArtifactStore(this.database, (operation) => this.guardStorage(operation));
      const admissions = new LocalTurnAdmissions(this.database, (input) => this.appendPlatformWithin(input),
        (admission) => this.inputQueue?.onAdmissionWithin(admission),
        (admission) => new LocalHarnessControlPlane(this.database, { environmentId: this.environmentId, userId: admission.run.userId })
          .assertNativeAdmissionWithin({ workspaceId: admission.run.workspaceId, environmentId: this.environmentId,
            threadId: admission.run.threadId, sessionId: admission.run.threadId }, admission.run.harnessSelection));
      this.environmentId = this.database.transaction(() => {
        admissions.initialize();
        initializeLocalHarnessBindings(this.database);
        const existingEnvironmentId = this.readEnvironmentId();
        if (existingEnvironmentId !== null) return existingEnvironmentId;
        const environmentId = `env_${randomUUID()}`;
        this.database.prepare("INSERT INTO metadata(key,value) VALUES ('local_environment_id_v1',?)").run(environmentId);
        return environmentId;
      }).immediate();
      this.admissions = admissions;
      this.threadReads = new LocalThreadReads(this.database, admissions);
      const inputs = new LocalThreadInputRepository(this.database, admissions, (input) => this.appendPlatformWithin(input));
      inputs.initialize();
      this.inputQueue = inputs;
      this.reviewTasks = new LocalReviewTasks(this.database);
      this.childResults = new LocalChildResults(
        this.database, admissions, inputs,
        (event, bindingId) => this.appendLifecycleWithin(event, bindingId),
        async (input) => this.replayLifecycle(input),
        (operation) => this.guardStorage(operation),
      );
      this.childResults.initialize();
      this.readThreadUserHistory = async (input) => this.guardStorage(() => readLocalThreadUserHistory(this.database, admissions, inputs, input));
      this.threadInputs = {
        admitSideChat: (...args) => this.guardThreadInputStorage(() => inputs.admitSideChat(...args)),
        enqueue: (input) => this.guardThreadInputStorage(() => inputs.enqueue(input)),
        list: (input) => this.guardThreadInputStorage(() => inputs.list(input)),
        getById: (input) => this.guardThreadInputStorage(() => inputs.getById(input)),
        update: (input) => this.guardThreadInputStorage(() => inputs.update(input)),
        claimForSteering: (input) => this.guardThreadInputStorage(() => inputs.claimForSteering(input)),
        remove: (input) => this.guardThreadInputStorage(() => inputs.remove(input)),
        setPaused: (input) => this.guardThreadInputStorage(() => inputs.setPaused(input)),
        recordReceipt: (input) => this.guardThreadInputStorage(() => inputs.recordReceipt(input)),
        reserveQueuedStart: (input) => this.guardThreadInputStorage(() => inputs.reserveQueuedStart(input)),
        readForMedia: (input) => this.guardThreadInputStorage(() => inputs.readForMedia(input)),
        listAcceptedForTurn: (input) => this.guardThreadInputStorage(() => inputs.listAcceptedForTurn(input)),
      };
      this.turnAdmissions = {
        admitReviewChild: async (...args) => this.guardStorage(() => admissions.admitReviewChild(...args)),
        admit: async (candidate, credentialAcquisition, folderAnchor) => this.guardStorage(() => admissions.admit(candidate, credentialAcquisition, folderAnchor)),
        readFolderAnchor: async (turnId) => this.guardStorage(() => admissions.readFolderAnchor(turnId)),
        hasFolderClosure: async (turnId) => this.guardStorage(() => admissions.hasFolderClosure(turnId)),
        recordFolderClosure: async (...args) => this.guardStorage(() => admissions.recordFolderClosure(...args)),
        readCredentialAcquisition: async (scope) => this.guardStorage(() => admissions.readCredentialAcquisition(scope)),
        matchesCredentialAcquisition: async (scope, expected) => this.guardStorage(() => admissions.matchesCredentialAcquisition(scope, expected)),
        findByRequest: async (threadId, requestId) => this.guardStorage(() => admissions.findByRequest(threadId, requestId)),
        getByTurn: async (turnId) => this.guardStorage(() => admissions.getByTurn(turnId)),
        hasMatchingInChatGrant: async (scope) => this.guardStorage(() =>
          this.database.transaction(() => hasLocalApprovalGrant(this.database, scope))()),
        readThreadSummary: async (scope) => this.guardStorage(() => this.threadReads.summary(scope)),
        readThreadActivity: async (scope) => this.guardStorage(() => this.threadReads.activity(scope)),
        listForRecovery: async (input) => this.guardStorage(() => admissions.listForRecovery(input)),
        listByThread: async (input) => this.guardStorage(() => admissions.listByThread(input)),
      };
      this.archiveLegacyFilesAfterCommit();
    } catch (error) {
      this.database?.close();
      throw sanitizeOpenError(error);
    }

    const live = withLiveLifecycleReads({
      append: async (event) => this.appendLifecycle(event),
      appendBatch: async (events) => this.appendLifecycleBatch(events),
      replay: async (input) => this.replayLifecycle(input),
    });
    this.lifecycleEvents = live;
    this.appendHarnessLifecycle = event => {
      const saved = this.appendLifecycleWithin(event);
      // Harness observations own their synchronous SQLite transaction.
      // Resume readers only after it unwinds. A rollback can at most
      // trigger an empty read, never publish an uncommitted event.
      queueMicrotask(() => live.invalidate(saved));
      return saved;
    };
    const harnessBindings = new LocalHarnessBindingRepository(this.database, this.appendHarnessLifecycle, this.admissions);
    this.readAttachmentRetirement = (scope) => this.guardHarnessStorage(() => harnessBindings.readAttachmentRetirement(scope));
    this.retireHarnessAttachment = (input) => this.guardHarnessStorage(() => harnessBindings.retireHarnessAttachment(input));
    this.harnessBindings = {
      reserveOpening:(input)=>this.guardHarnessStorage(()=>harnessBindings.reserveOpening(input)),
      beginOpeningDispatch:(input)=>this.guardHarnessStorage(()=>harnessBindings.beginOpeningDispatch(input)),
      cancelReservedOpening:(input)=>this.guardHarnessStorage(()=>harnessBindings.cancelReservedOpening(input)),
      acknowledgeOpening:(input)=>this.guardHarnessStorage(()=>harnessBindings.acknowledgeOpening(input)),
      readOpening:(scope)=>this.guardHarnessStorage(()=>harnessBindings.readOpening(scope)),
      freezeAndClaim: (input) => this.guardHarnessStorage(() => harnessBindings.freezeAndClaim(input)),
      markRecoveryRequired: (input) => this.guardHarnessStorage(() => harnessBindings.markRecoveryRequired(input)),
      freeze: (selection, events) => this.guardHarnessStorage(() => harnessBindings.freeze(selection, events)),
      read: (scope) => this.guardHarnessStorage(() => harnessBindings.read(scope)),
      attach: (input) => this.guardHarnessStorage(() => harnessBindings.attach(input)),
      lookupObservation: (input) => this.guardHarnessStorage(() => harnessBindings.lookupObservation(input)),
      appendObservation: (input) => this.guardHarnessStorage(() => harnessBindings.appendObservation(input)),
    };
    this.events = {
      append: async (input) => this.appendPlatform(input),
      appendBatch: async (inputs) => this.appendPlatformBatch(inputs),
      replay: async (input) => this.replayPlatform(input),
      listAll: async (threadId) => this.listAllPlatform(threadId),
    };
    this.workspaceGrants = {
      gitIdentityChangedReason: GIT_IDENTITY_CHANGED,
      isLegacyGitMismatch,
      read: async (workspaceId) => this.guardStorage(() => new LocalWorkspaceGrantRecords(this.database).read(workspaceId)),
      list: async () => this.guardStorage(() => new LocalWorkspaceGrantRecords(this.database).list()),
      write: async (value, select, remounted) => this.guardStorage(() => new LocalWorkspaceGrantRecords(this.database).write(value, select, remounted)),
      select: async (workspaceId) => this.guardStorage(() => new LocalWorkspaceGrantRecords(this.database).select(workspaceId)),
      clear: async (workspaceId) => this.guardStorage(() => new LocalWorkspaceGrantRecords(this.database).clear(workspaceId)),
      listProjects: async () => this.guardStorage(() => new LocalWorkspaceProjectRecords(this.database).list()),
      findKnownWorkspaceId: async (identity) => this.guardStorage(() => new LocalWorkspaceProjectRecords(this.database).findWorkspaceId(identity)),
      rememberValidatedCurrent: async (value) => this.guardStorage(() => this.database.transaction(() => {
        const current = new LocalWorkspaceGrantRecords(this.database).read(value.grant.workspaceId);
        const sameIdentity = current?.version === 2 && value.version === 2
          ? current.gitMetadataIdentity === value.gitMetadataIdentity
          : current?.version === 3 && value.version === 3 &&
            current.filesystemIdentity.device === value.filesystemIdentity.device && current.filesystemIdentity.inode === value.filesystemIdentity.inode &&
            current.filesystemIdentity.birthtimeNs === value.filesystemIdentity.birthtimeNs;
        if (!current || !sameIdentity || current.grant.readiness !== "ready" || current.path !== value.path ||
            current.grant.grantedAt !== value.grant.grantedAt)
          throw new Error("Workspace grant changed before project association was retained");
        new LocalWorkspaceProjectRecords(this.database).rememberValidated(value.grant,
          value.version === 2 ? value.gitMetadataIdentity : value.filesystemIdentity);
      }).immediate()),
      rememberUnlinked: async (workspaceIds) => this.guardStorage(() => this.database.transaction(() => {
        new LocalWorkspaceProjectRecords(this.database).rememberUnlinked(workspaceIds);
      }).immediate()),
      hideProject: async (workspaceId) => this.guardStorage(() => this.database.transaction(() => {
        if (new LocalWorkspaceGrantRecords(this.database).read(workspaceId))
          throw new Error("Revoke workspace access before hiding its project");
        new LocalWorkspaceProjectRecords(this.database).hide(workspaceId);
      }).immediate()),
    };
    this.providerSelection = {
      read: async () => this.readProviderSelection(),
      write: async (value) => this.writeProviderSelection(value),
      clear: async () => this.clearProviderSelection(),
    };
    this.skillPackages = localSkillPackages(this.database, operation => this.guardStorage(operation));
    this.skillPreferences = localSkillPreferences(this.database, operation => this.guardStorage(operation));
    const providerPreferences = new LocalProviderPreferencesRecords(this.database);
    this.providerPreferences = {
      read: async (workspaceId) => this.guardStorage(() => providerPreferences.read(workspaceId)),
      write: async (workspaceId, preferences) => this.guardStorage(() => providerPreferences.write(workspaceId, preferences)),
      readProfileVisibility: async () => this.guardStorage(() => providerPreferences.readProfileVisibility()),
      writeProfileVisibility: async (visibleModelIds) => this.guardStorage(() => providerPreferences.writeProfileVisibility(visibleModelIds)),
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.childResults.closeWaits();
    this.database.close();
  }

  private configureAndAcquireExclusiveLock(): void {
    this.database.pragma("busy_timeout = 0");
    const journalMode = this.database.pragma("journal_mode = WAL", { simple: true });
    if (String(journalMode).toLowerCase() !== "wal") {
      throw corruptStore("SQLite WAL mode could not be enabled");
    }
    // Reclaim oversized WAL files on reuse after a checkpoint without
    // forcing checkpoints during active writes.
    this.database.pragma("journal_size_limit = 4194304");
    this.database.pragma("synchronous = FULL");
    const synchronous = this.database.pragma("synchronous", { simple: true });
    if (synchronous !== 2) throw corruptStore("SQLite FULL durability is unavailable");
    this.database.pragma("locking_mode = EXCLUSIVE");
    const lockingMode = this.database.pragma("locking_mode", { simple: true });
    if (String(lockingMode).toLowerCase() !== "exclusive") {
      throw corruptStore("SQLite exclusive locking is unavailable");
    }
    // This transaction acquires SQLite's real exclusive lock before migration
    // and readiness without leaving a probe table or row behind.
    this.database.exec("BEGIN EXCLUSIVE");
    try {
      this.database.prepare("SELECT name FROM sqlite_master LIMIT 1").get();
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private createSchemaIfNew(): void {
    const tables = this.database.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    `).all() as { name: string }[];
    if (tables.length > 0) {
      const present = new Set(tables.map(({ name }) => name));
      if (!present.has("metadata") || !present.has("events") || !present.has("workspace_grant")) {
        throw new LocalPersistenceError("corrupt", "Local database schema is incomplete");
      }
      const schemaVersion = this.database.prepare("SELECT value FROM metadata WHERE key = 'schema_version'").get() as { value: string } | undefined;
      if (schemaVersion && !supportedSchemaVersion(schemaVersion.value)) {
        throw new LocalPersistenceError("corrupt", "Local database schema version is unsupported");
      }
      const marker = this.database.prepare("SELECT value FROM metadata WHERE key = 'legacy_migration_complete'").get() as { value: string } | undefined;
      const records = this.database.prepare("SELECT 1 FROM events UNION ALL SELECT 1 FROM workspace_grant LIMIT 1").get();
      if (!marker && records) throw new LocalPersistenceError("corrupt", "Local database is populated without a migration marker");
      return;
    }
    this.database.transaction(() => {
      this.database.exec(`
        CREATE TABLE metadata (
          key TEXT PRIMARY KEY NOT NULL,
          value TEXT NOT NULL
        );
        CREATE TABLE events (
          insertion_order INTEGER PRIMARY KEY AUTOINCREMENT,
          family TEXT NOT NULL CHECK (family IN ('platform', 'lifecycle')),
          event_id TEXT NOT NULL UNIQUE,
          thread_id TEXT NOT NULL,
          turn_id TEXT,
          stream_type TEXT NOT NULL,
          stream_id TEXT NOT NULL,
          sequence INTEGER NOT NULL CHECK (sequence > 0),
          cursor TEXT UNIQUE,
          idempotency_key TEXT NOT NULL,
          fingerprint TEXT NOT NULL,
          event_json TEXT NOT NULL,
          UNIQUE (family, stream_type, stream_id, sequence),
          UNIQUE (family, stream_type, stream_id, idempotency_key)
        );
        CREATE INDEX events_family_order ON events(family, insertion_order);
        CREATE INDEX events_stream_order ON events(family, stream_type, stream_id, sequence);
        CREATE TABLE workspace_grant (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          value_json TEXT NOT NULL
        );
      `);
    }).exclusive();
  }

  private migrateOrValidate(): void {
    const version = this.database.prepare("SELECT value FROM metadata WHERE key = 'schema_version'").get() as { value: string } | undefined;
    if (version && !supportedSchemaVersion(version.value)) {
      throw corruptStore("Local database schema version is unsupported");
    }
    const marker = this.database.prepare("SELECT value FROM metadata WHERE key = 'legacy_migration_complete'").get() as { value: string } | undefined;
    if (marker) {
      if (marker.value !== "1") throw corruptStore("Local migration marker is invalid");
      this.migrateRetainedWorkspaceGrants();
      return;
    }
    if (this.hasArchivedMigrationEvidence()) {
      throw corruptStore("Archived migration evidence has no matching database marker");
    }

    const hasRecords = (this.database.prepare("SELECT 1 FROM events LIMIT 1").get() !== undefined)
      || (this.database.prepare("SELECT 1 FROM workspace_grant LIMIT 1").get() !== undefined);
    if (hasRecords) throw corruptStore("Local database is populated without a migration marker");

    const platformEvents = this.readLegacyPlatformEvents();
    const storedGrant = this.readLegacyGrant();
    this.database.transaction(() => {
      for (const event of platformEvents) this.insertMigratedPlatformEvent(event);
      if (storedGrant) {
        this.database.prepare("INSERT INTO workspace_grant(id, value_json) VALUES (1, ?)")
          .run(JSON.stringify(storedGrant));
      }
      this.database.prepare("INSERT INTO metadata(key, value) VALUES ('schema_version', ?)")
        .run("1");
      this.database.prepare("INSERT INTO metadata(key, value) VALUES ('legacy_migration_complete', '1')").run();
      this.migrateRetainedWorkspaceGrants();
    }).exclusive();
  }

  private readLegacyPlatformEvents(): PlatformEvent[] {
    const filePath = join(this.storageDirectory, "thread-events.json");
    if (!existsSync(filePath)) return [];
    try {
      const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      const file = LegacyPlatformFileSchema.parse(raw);
      return file.events.map((event) => PlatformEventSchema.parse(event));
    } catch {
      throw corruptStore("Legacy local event data is invalid");
    }
  }

  private readLegacyGrant(): StoredLocalWorkspaceGrant | null {
    const filePath = join(this.storageDirectory, "workspace-grant.json");
    if (!existsSync(filePath)) return null;
    try {
      const raw: unknown = JSON.parse(readFileSync(filePath, "utf8"));
      return parseStoredGrant(raw);
    } catch {
      throw corruptStore("Legacy workspace grant data is invalid");
    }
  }

  private insertMigratedPlatformEvent(event: PlatformEvent): void {
    const streamType = event.scopeType;
    const previous = this.database.prepare(`
      SELECT sequence FROM events WHERE family = 'platform' AND stream_type = ? AND stream_id = ? ORDER BY sequence DESC LIMIT 1
    `).get(streamType, event.scopeId) as { sequence: number } | undefined;
    if (event.sequence !== (previous?.sequence ?? 0) + 1) {
      throw corruptStore("Legacy local event sequence is invalid");
    }
    this.insertEvent({
      family: "platform",
      eventId: event.eventId,
      threadId: event.threadId,
      turnId: null,
      streamType,
      streamId: event.scopeId,
      sequence: event.sequence,
      cursor: event.cursor,
      idempotencyKey: event.idempotencyKey,
      fingerprint: platformFingerprint(event),
      event,
    });
  }

  private appendPlatform(input: AppendEventInput): PlatformEvent {
    return this.guardStorage(() => this.database.transaction(() => this.appendPlatformWithin(input)).immediate());
  }

  private appendPlatformBatch(inputs: readonly AppendEventInput[]): readonly PlatformEvent[] {
    return this.guardStorage(() => this.database.transaction(() => inputs.map((input) => this.appendPlatformWithin(input))).immediate());
  }

  private appendPlatformWithin(input: AppendEventInput): PlatformEvent {
    const scope = EventScopeSchema.parse({ scopeType: input.scopeType, scopeId: input.scopeId });
    const existing = this.database.prepare(`
      SELECT event_json, fingerprint, family, stream_id, stream_type, event_id, thread_id,
        turn_id, sequence, cursor, idempotency_key
      FROM events WHERE family = 'platform' AND stream_type = ? AND stream_id = ? AND idempotency_key = ?
    `).get(scope.scopeType, scope.scopeId, input.idempotencyKey) as EventRow | undefined;
    if (existing) {
      const saved = parseStoredPlatformEvent(existing.event_json);
      const retry = PlatformEventSchema.parse({
        ...input,
        eventId: saved.eventId,
        cursor: saved.cursor,
        sequence: saved.sequence,
        createdAt: saved.createdAt,
      });
      if (existing.fingerprint !== platformFingerprint(retry)) {
        throw new EventStoreError("idempotency_conflict", "Idempotency key was already used for a different event");
      }
      return saved;
    }
    const last = this.database.prepare(`
      SELECT sequence FROM events WHERE family = 'platform' AND stream_type = ? AND stream_id = ? ORDER BY sequence DESC LIMIT 1
    `).get(scope.scopeType, scope.scopeId) as { sequence: number } | undefined;
    const event = PlatformEventSchema.parse({
      ...input,
      eventId: this.idGenerator.nextEventId(),
      cursor: this.idGenerator.nextCursor(),
      sequence: (last?.sequence ?? 0) + 1,
      createdAt: this.clock.now(),
    });
    this.insertEvent({
      family: "platform", eventId: event.eventId, threadId: event.threadId, turnId: null,
      streamType: event.scopeType, streamId: event.scopeId, sequence: event.sequence,
      cursor: event.cursor, idempotencyKey: event.idempotencyKey, fingerprint: platformFingerprint(event),
      event,
    });
    return event;
  }

  private appendLifecycle(event: LifecycleEvent): LifecycleEvent {
    const appended = this.guardStorage(() => this.database.transaction(() => this.appendLifecycleWithin(event)).immediate());
    this.childResults.wakeCommittedLifecycle([appended]);
    return appended;
  }

  private appendLifecycleBatch(events: readonly LifecycleEvent[]): readonly LifecycleEvent[] {
    const appended = this.guardStorage(() => this.database.transaction(() => {
      // A write transaction owns the stream until commit. Only an actual
      // insert can move its tail; an idempotent retry may return an older row.
      const tails = new Map<string, LifecycleEvent>();
      return events.map((event) => this.appendLifecycleWithin(event, undefined, tails));
    }).immediate());
    this.childResults.wakeCommittedLifecycle(appended);
    return appended;
  }

  private appendLifecycleWithin(input: LifecycleEvent, childResultBindingId?: string, tails?: Map<string, LifecycleEvent>): LifecycleEvent {
    const event = parseLifecycleEvent(input);
    this.childResults.assertLifecycleOwnerWithin(event, childResultBindingId);
    this.admissions?.assertLifecycleIdentity(event);
    const fingerprint = createStableEventFingerprint(event);
    this.lifecycleKeyStatement ??= this.database.prepare(`
      SELECT event_json, fingerprint
      FROM events WHERE family = 'lifecycle' AND stream_type = 'turn' AND stream_id = ? AND idempotency_key = ?
    `);
    const existing = this.lifecycleKeyStatement.get(event.turnId, event.idempotencyKey) as Pick<EventRow, "event_json" | "fingerprint"> | undefined;
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new EventStoreError("idempotency_conflict", "Lifecycle idempotency key was already used for a different event");
      }
      const stored = parseStoredLifecycleEvent(existing.event_json);
      this.childResults.projectWaitSettlementWithin(stored, true);
      return stored;
    }
    this.childResults.assertProviderSuccessAllowedWithin(event);
    const inserted = tails?.get(event.turnId);
    this.lifecycleTailStatement ??= this.database.prepare(`
      SELECT thread_id, sequence, event_json FROM events
      WHERE family = 'lifecycle' AND stream_type = 'turn' AND stream_id = ?
      ORDER BY sequence DESC LIMIT 1
    `);
    const stored = inserted ? undefined : this.lifecycleTailStatement.get(event.turnId) as
      { thread_id: string; sequence: number; event_json: string } | undefined;
    if ((inserted && inserted.threadId !== event.threadId) || (stored && stored.thread_id !== event.threadId)) {
      throw new EventStoreError("corrupt_event_stream", "Lifecycle turn identity changed thread");
    }
    const previous = inserted ?? (stored && parseStoredLifecycleEvent(stored.event_json));
    if (previous && isTerminal(previous)) {
      throw new EventStoreError("terminal_stream", "Turn already has terminal lifecycle evidence");
    }
    const expected = (inserted?.sequence ?? stored?.sequence ?? 0) + 1;
    if (event.sequence !== expected) {
      throw new EventStoreError("sequence_gap", `Lifecycle sequence must be ${expected}, received ${event.sequence}`);
    }
    this.insertEvent({
      family: "lifecycle", eventId: event.eventId, threadId: event.threadId,
      turnId: event.turnId, streamType: "turn", streamId: event.turnId,
      sequence: event.sequence, cursor: null, idempotencyKey: event.idempotencyKey,
      fingerprint, event,
    });
    this.inputQueue?.projectLifecycleWithin(event);
    this.childResults.projectWaitSettlementWithin(event);
    this.childResults.projectChildGraphWithin(event);
    this.reviewTasks.projectWithin(event);
    if (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted") {
      this.database.prepare(`UPDATE metadata SET value=json_set(value,'$.state',?)
        WHERE key=? AND json_extract(value,'$.turn')=?`)
        .run(event.type === "turn.completed" ? "delivered" : "unconfirmed", "context-v1:" + event.runAttemptId, event.turnId);
    }
    tails?.set(event.turnId, event);
    return event;
  }

  private insertEvent(input: {
    family: "platform" | "lifecycle";
    eventId: string;
    threadId: string;
    turnId: string | null;
    streamType: string;
    streamId: string;
    sequence: number;
    cursor: string | null;
    idempotencyKey: string;
    fingerprint: string;
    event: PlatformEvent | LifecycleEvent;
  }): void {
    try {
      this.insertEventStatement ??= this.database.prepare(`
        INSERT INTO events(family, event_id, thread_id, turn_id, stream_type, stream_id, sequence, cursor, idempotency_key, fingerprint, event_json)
        VALUES (@family, @eventId, @threadId, @turnId, @streamType, @streamId, @sequence, @cursor, @idempotencyKey, @fingerprint, @eventJson)
      `);
      this.insertEventStatement.run({ ...input, eventJson: JSON.stringify(input.event) });
      // Migration may insert events before the read cache exists. A rollback
      // only costs a cache miss, as transactional reads always bypass it.
      this.threadReads?.invalidate(input.threadId);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      if (code.startsWith("SQLITE_CONSTRAINT")) {
        const message = error instanceof Error ? error.message : "";
        if (message.includes("events.cursor")) {
          throw new EventStoreError("cursor_conflict", "Generated event cursor already exists");
        }
        throw new EventStoreError("event_id_conflict", "Local event identity conflicts with existing history");
      }
      throw new LocalPersistenceError("unavailable", "Local event could not be stored safely");
    }
  }

  private replayPlatform(input: ReplayEventsInput): ReplayEventsResult {
    return this.guardStorage(() => this.replayPlatformWithin(input));
  }

  private replayPlatformWithin(input: ReplayEventsInput): ReplayEventsResult {
    const scope = EventScopeSchema.parse(input.scope);
    validateReplayLimit(input.limit);
    const afterCursor = input.afterCursor === null ? null : EventCursorSchema.parse(input.afterCursor);
    let afterSequence = 0;
    if (afterCursor !== null) {
      const anchor = this.database.prepare(`
        SELECT sequence FROM events
        WHERE family = 'platform' AND stream_type = ? AND stream_id = ? AND cursor = ?
      `).get(scope.scopeType, scope.scopeId, afterCursor) as { sequence: number } | undefined;
      if (!anchor) {
        throw new EventStoreError("cursor_not_found", "Replay cursor does not exist in the requested scope");
      }
      afterSequence = anchor.sequence;
    }
    const rows = this.database.prepare(`
      SELECT event_json FROM events
      WHERE family = 'platform' AND stream_type = ? AND stream_id = ? AND sequence > ?
      ORDER BY sequence LIMIT ?
    `).all(scope.scopeType, scope.scopeId, afterSequence, input.limit) as { event_json: string }[];
    const page = rows.map(({ event_json }) => parseStoredPlatformEvent(event_json));
    return { events: page, nextCursor: page.at(-1)?.cursor ?? null };
  }

  private replayLifecycle(input: ReplayLifecycleEventsInput): ReplayLifecycleEventsResult {
    return this.guardStorage(() => this.replayLifecycleWithin(input));
  }

  private replayLifecycleWithin(input: ReplayLifecycleEventsInput): ReplayLifecycleEventsResult {
    validateReplayLimit(input.limit);
    if (input.afterSequence !== null && (!Number.isSafeInteger(input.afterSequence) || input.afterSequence < 0)) {
      throw new EventStoreError("cursor_not_found", "Invalid lifecycle replay sequence");
    }
    const after = input.afterSequence ?? 0;
    const page = new LifecycleReplayPage(input);
    this.lifecycleReplayStatement ??= this.database.prepare(`
      SELECT event_json FROM events WHERE family = 'lifecycle' AND stream_type = 'turn' AND stream_id = ? AND sequence > ?
      ORDER BY sequence LIMIT ?
    `);
    const rows = this.lifecycleReplayStatement.iterate(input.turnId, after, input.limit) as Iterable<{ event_json: string }>;
    for (const { event_json } of rows) {
      if (!page.append(parseStoredLifecycleEvent(event_json))) break;
    }
    return page.result();
  }

  private listAllPlatform(threadId?: PlatformEvent["threadId"]): readonly PlatformEvent[] {
    return this.guardStorage(() => {
      // A thread spans its metadata stream and multiple run streams. Preserve
      // insertion order across them without decoding other conversations.
      const rows = (threadId === undefined
        ? this.database.prepare("SELECT event_json FROM events WHERE family = 'platform' ORDER BY insertion_order").all()
        : this.database.prepare("SELECT event_json FROM events WHERE family = 'platform' AND thread_id = ? ORDER BY insertion_order").all(threadId)
      ) as { event_json: string }[];
      return rows.map(({ event_json }) => parseStoredPlatformEvent(event_json));
    });
  }

  private migrateRetainedWorkspaceGrants(): void {
    const version = this.database.prepare("SELECT value FROM metadata WHERE key = 'schema_version'").get() as { value: string };
    if (version.value === String(SCHEMA_VERSION) || version.value === LOCAL_FOLDER_PROFILE_VERSION) return;
    if (version.value !== "1") throw corruptStore("Local database schema version is unsupported");
    this.database.transaction(() => {
      const row = this.database.prepare("SELECT value_json FROM workspace_grant WHERE id = 1").get() as { value_json: string } | undefined;
      const grant = row ? parseStoredGrant(JSON.parse(row.value_json)) : null;
      this.database.exec(`ALTER TABLE workspace_grant RENAME TO workspace_grant_v1;
        CREATE TABLE workspace_grant (workspace_id TEXT PRIMARY KEY NOT NULL, value_json TEXT NOT NULL);`);
      if (grant && row) {
        this.database.prepare("INSERT INTO workspace_grant(workspace_id, value_json) VALUES (?, ?)").run(grant.grant.workspaceId, row.value_json);
        this.database.prepare("INSERT INTO metadata(key, value) VALUES ('selected_workspace_id_v1', ?)").run(grant.grant.workspaceId);
      }
      this.ensureAdmissionCredentialColumn();
      this.database.exec("DROP TABLE workspace_grant_v1");
      this.database.prepare("UPDATE metadata SET value = ? WHERE key = 'schema_version'").run(String(SCHEMA_VERSION));
    }).immediate();
  }

  private ensureAdmissionCredentialColumn(): void {
    if (this.validateAdmissionCredentialColumn(false) === false)
      this.database.exec("ALTER TABLE turn_admissions ADD COLUMN credential_acquisition_json TEXT");
  }

  /** Undefined means the admission owner has not initialized its table yet. */
  private validateAdmissionCredentialColumn(required: boolean): boolean | undefined {
    const table = this.database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'turn_admissions'").get();
    if (!table) return undefined;
    const columns = this.database.pragma("table_info(turn_admissions)") as { name: string; type: string; notnull: number; pk: number; dflt_value: unknown }[];
    const column = columns.find(({ name }) => name === "credential_acquisition_json");
    if ((!column && required) || (column && (column.type.toUpperCase() !== "TEXT" || column.notnull !== 0 || column.pk !== 0 || column.dflt_value !== null)))
      throw corruptStore("Private admission credential column is incompatible");
    return column !== undefined;
  }

  private readProviderSelection(): { readonly providerId: ProviderId; readonly modelId: string } | null {
    return this.guardStorage(() => {
      const row = this.database.prepare("SELECT value FROM metadata WHERE key = ?")
        .get(PROVIDER_SELECTION_METADATA_KEY) as { value: string } | undefined;
      if (!row) return null;
      try {
        const { providerId, modelId } = ProviderSelectionSchema.parse(JSON.parse(row.value));
        return { providerId, modelId };
      } catch {
        throw corruptStore("Stored provider selection is invalid");
      }
    });
  }

  private writeProviderSelection(value: { readonly providerId: ProviderId; readonly modelId: string }): void {
    let selection: z.infer<typeof ProviderSelectionSchema>;
    try {
      selection = ProviderSelectionSchema.parse({ version: 1, ...value });
    } catch {
      throw corruptStore("Provider selection is invalid");
    }
    this.guardStorage(() => this.database.transaction(() => {
      this.database.prepare(`INSERT INTO metadata(key, value) VALUES (?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
        .run(PROVIDER_SELECTION_METADATA_KEY, JSON.stringify(selection));
    }).immediate());
  }

  private clearProviderSelection(): void {
    this.guardStorage(() => this.database.transaction(() => {
      this.database.prepare("DELETE FROM metadata WHERE key = ?").run(PROVIDER_SELECTION_METADATA_KEY);
    }).immediate());
  }

  private async guardThreadInputStorage<T>(operation: () => T | Promise<T>): Promise<T> {
    if (this.closed) throw new LocalPersistenceError("unavailable", "Local input persistence is closed");
    try { return await operation(); }
    catch (error) {
      if (error instanceof ThreadInputConflictError || error instanceof LocalHarnessControlPlaneError || error instanceof EventStoreError || error instanceof LocalPersistenceError) throw error;
      throw new LocalPersistenceError("unavailable", "Local input persistence could not complete safely");
    }
  }

  private readEnvironmentId(): string | null {
    const row = this.database.prepare("SELECT value FROM metadata WHERE key='local_environment_id_v1'").get() as { value: string } | undefined;
    if (!row) return null;
    if (!/^env_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(row.value)) {
      throw corruptStore("Stored local environment identity is invalid");
    }
    return row.value;
  }

  private async guardHarnessStorage<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation(); }
    catch (error) {
      if (error instanceof EventStoreError || error instanceof LocalPersistenceError || error instanceof HarnessPersistenceError) throw error;
      throw new LocalPersistenceError("unavailable", "Local harness persistence operation failed safely");
    }
  }

  private guardStorage<T>(operation: () => T): T {
    try {
      return operation();
    } catch (error) {
      if (error instanceof LocalHarnessControlPlaneError || error instanceof EventStoreError || error instanceof LocalPersistenceError) throw error;
      throw new LocalPersistenceError("unavailable", "Local persistence operation failed safely");
    }
  }

  private checkIntegrity(): void {
    const result = this.database.pragma("quick_check") as { quick_check: string }[];
    if (result.length !== 1 || result[0]?.quick_check !== "ok") throw corruptStore("Local database integrity check failed");
  }

  private databaseRevision(): string {
    // data_version tracks commits by other connections. total_changes covers
    // our own writes, and schema_version also covers DDL without row changes.
    const data = this.database.pragma("data_version", { simple: true });
    const schema = this.database.pragma("schema_version", { simple: true });
    const writes = this.database.prepare("SELECT total_changes()").pluck().get();
    return `${data}:${schema}:${writes}`;
  }

  private validateDatabase(): void {
    const marker = this.database.prepare("SELECT value FROM metadata WHERE key = 'legacy_migration_complete'").get() as { value: string } | undefined;
    const version = this.database.prepare("SELECT value FROM metadata WHERE key = 'schema_version'").get() as { value: string } | undefined;
    if (marker?.value !== "1" || !supportedSchemaVersion(version?.value)) throw corruptStore("Local database metadata is invalid");
    const folderMarker = this.database.prepare("SELECT value FROM metadata WHERE key = ?")
      .get(LOCAL_FOLDER_PROFILE_MARKER) as { value: string } | undefined;
    if (version?.value === LOCAL_FOLDER_PROFILE_VERSION ? folderMarker?.value !== "1" : folderMarker !== undefined)
      throw corruptStore("Local database folder migration marker is invalid");
    this.assertRequiredIndexes();
    this.validateProviderSelectionMetadata();
    new LocalWorkspaceProjectRecords(this.database).list();
    this.validateAdmissionCredentialColumn(version?.value !== "1");
    validateLocalTurnArtifacts(this.database);

    const rows = this.database.prepare(`
      SELECT family, event_json, fingerprint, event_id, thread_id, turn_id,
        stream_type, stream_id, sequence, cursor, idempotency_key
      FROM events ORDER BY insertion_order
    `).iterate() as Iterable<EventRow>;
    if (version?.value === "1" && this.database.prepare("SELECT 1 FROM workspace_grant WHERE id != 1 LIMIT 1").get()) {
      throw corruptStore("Stored workspace grant identity is invalid");
    }
    const platformSequence = new Map<string, number>();
    const lifecycleSequence = new Map<string, { sequence: number; threadId: string; terminal: boolean }>();
    for (const row of rows) {
      if (row.family === "platform") {
        const event = parseStoredPlatformEvent(row.event_json);
        if (event.type === "run.created" && event.payload.run.executionCapability === "folder_read_only" &&
            version?.value !== LOCAL_FOLDER_PROFILE_VERSION)
          throw corruptStore("Folder admission has no compatible profile version");
        const key = `${event.scopeType}:${event.scopeId}`;
        const expected = (platformSequence.get(key) ?? 0) + 1;
        if (event.sequence !== expected) throw corruptStore("Local platform event sequence is invalid");
        if (row.event_id !== event.eventId || row.thread_id !== event.threadId || row.turn_id !== null
          || row.stream_type !== event.scopeType || row.stream_id !== event.scopeId
          || row.sequence !== event.sequence || row.cursor !== event.cursor
          || row.idempotency_key !== event.idempotencyKey || row.fingerprint !== platformFingerprint(event)) {
          throw corruptStore("Local platform event index is inconsistent");
        }
        platformSequence.set(key, event.sequence);
      } else if (row.family === "lifecycle") {
        const event = parseStoredLifecycleEvent(row.event_json);
        const previous = lifecycleSequence.get(event.turnId);
        if (previous && (previous.threadId !== event.threadId || previous.terminal)) throw corruptStore("Local lifecycle stream identity is invalid");
        const expected = (previous?.sequence ?? 0) + 1;
        if (event.sequence !== expected) throw corruptStore("Local lifecycle event sequence is invalid");
        if (row.event_id !== event.eventId || row.thread_id !== event.threadId || row.turn_id !== event.turnId
          || row.stream_type !== "turn" || row.stream_id !== event.turnId
          || row.sequence !== event.sequence || row.cursor !== null
          || row.idempotency_key !== event.idempotencyKey
          || row.fingerprint !== createStableEventFingerprint(event)) {
          throw corruptStore("Local lifecycle event index is inconsistent");
        }
        lifecycleSequence.set(event.turnId, { sequence: event.sequence, threadId: event.threadId, terminal: isTerminal(event) });
      } else {
        throw corruptStore("Local event family is invalid");
      }
    }
    if (version?.value === "1") {
      const row = this.database.prepare("SELECT value_json FROM workspace_grant WHERE id = 1").get() as { value_json: string } | undefined;
      if (row) {
        try { parseStoredGrant(JSON.parse(row.value_json)); }
        catch { throw corruptStore("Stored workspace grant is invalid"); }
      }
      if (this.database.prepare("SELECT 1 FROM metadata WHERE key = 'selected_workspace_id_v1'").get())
        throw corruptStore("Legacy workspace selection is incompatible");
    } else {
      new LocalWorkspaceGrantRecords(this.database).validate();
    }
  }

  private validateProviderSelectionMetadata(): void {
    const row = this.database.prepare("SELECT value FROM metadata WHERE key = ?")
      .get(PROVIDER_SELECTION_METADATA_KEY) as { value: string } | undefined;
    if (!row) return;
    try {
      ProviderSelectionSchema.parse(JSON.parse(row.value));
    } catch {
      throw corruptStore("Stored provider selection is invalid");
    }
  }

  private assertRequiredIndexes(): void {
    this.assertRequiredTableKeys();
    const indexes = this.database.pragma("index_list(events)") as { name: string; unique: number; partial: number; origin: string }[];
    const columnsByIndex = new Map<string, readonly string[]>();
    for (const index of indexes) {
      const escapedName = index.name.replaceAll("'", "''");
      const columns = this.database.pragma(`index_info('${escapedName}')`) as { name: string | null }[];
      columnsByIndex.set(index.name, columns.map(({ name }) => name ?? ""));
    }
    const hasIndex = (columns: readonly string[], unique: boolean): boolean => indexes.some((index) => {
      const actual = columnsByIndex.get(index.name) ?? [];
      return Boolean(index.unique) === unique && index.partial === 0 && actual.length === columns.length
        && actual.every((column, position) => column === columns[position]);
    });
    const requiredUnique = [
      ["event_id"],
      ["cursor"],
      ["family", "stream_type", "stream_id", "sequence"],
      ["family", "stream_type", "stream_id", "idempotency_key"],
    ] as const;
    if (requiredUnique.some((columns) => !hasIndex(columns, true))) {
      throw corruptStore("Local database uniqueness constraints are incomplete");
    }
    if (!hasIndex(["family", "insertion_order"], false)
      || !hasIndex(["family", "stream_type", "stream_id", "sequence"], false)) {
      throw corruptStore("Local database lookup indexes are incomplete");
    }
  }

  private assertRequiredTableKeys(): void {
    const metadata = this.database.pragma("table_info(metadata)") as { name: string; type: string; pk: number }[];
    const events = this.database.pragma("table_info(events)") as { name: string; type: string; pk: number }[];
    const grants = this.database.pragma("table_info(workspace_grant)") as { name: string; type: string; pk: number; notnull: number }[];
    const metadataKey = metadata.find(({ name }) => name === "key");
    const eventOrder = events.find(({ name }) => name === "insertion_order");
    const version = this.database.prepare("SELECT value FROM metadata WHERE key = 'schema_version'").get() as { value: string } | undefined;
    const legacy = !version || version.value === "1";
    const grantId = grants.find(({ name }) => name === (legacy ? "id" : "workspace_id"));
    const eventIndexes = this.database.pragma("index_list(events)") as { origin: string }[];
    const grantIndexes = this.database.pragma("index_list(workspace_grant)") as { origin: string }[];
    if (metadataKey?.type.toUpperCase() !== "TEXT" || metadataKey.pk !== 1
      || metadata.filter(({ pk }) => pk > 0).length !== 1
      || eventOrder?.type.toUpperCase() !== "INTEGER" || eventOrder.pk !== 1
      || events.filter(({ pk }) => pk > 0).length !== 1
      || grantId?.type.toUpperCase() !== (legacy ? "INTEGER" : "TEXT") || grantId.pk !== 1
      || grants.filter(({ pk }) => pk > 0).length !== 1
      || eventIndexes.some(({ origin }) => origin === "pk")
      || (legacy && grantIndexes.some(({ origin }) => origin === "pk"))
      || grants.length !== 2
      || grants.find(({ name }) => name === "value_json")?.type.toUpperCase() !== "TEXT"
      || grants.find(({ name }) => name === "value_json")?.notnull !== 1
      || (!legacy && grantId.notnull !== 1)) {
      throw corruptStore("Local database primary keys are incompatible");
    }
  }

  private assertRecoveryEvidenceBeforeOpen(databasePath: string, databaseExists: boolean): void {
    if (!databaseExists && this.hasArchivedMigrationEvidence()) {
      throw corruptStore("Local database is missing while migration evidence exists");
    }
    if (databaseExists && this.hasArchivedMigrationEvidence() && statSync(databasePath).size === 0) {
      throw corruptStore("Archived migration evidence has no valid matching database");
    }
    if (!existsSync(databasePath) && ["-wal", "-shm", "-journal"].some((suffix) => existsSync(`${databasePath}${suffix}`))) {
      throw corruptStore("Local database is missing while SQLite recovery files exist");
    }
  }

  private assertArchiveMarkerInOpenDatabase(): void {
    if (!this.hasArchivedMigrationEvidence()) return;
    try {
      const version = this.database.prepare("SELECT value FROM metadata WHERE key = 'schema_version'").get() as { value: string } | undefined;
      const marker = this.database.prepare("SELECT value FROM metadata WHERE key = 'legacy_migration_complete'").get() as { value: string } | undefined;
      if (!supportedSchemaVersion(version?.value) || marker?.value !== "1") {
        throw new Error("missing migration marker");
      }
    } catch {
      throw corruptStore("Archived migration evidence has no valid matching database");
    }
  }

  private validateExistingDatabaseBeforeMutation(): string | undefined {
    const revision = this.database.pragma("journal_mode", { simple: true }) === "wal"
      ? this.databaseRevision() : undefined;
    this.checkIntegrity();
    const tables = this.database.prepare(`
      SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
    `).all() as { name: string }[];
    if (tables.length === 0) return;
    const present = new Set(tables.map(({ name }) => name));
    if (!present.has("metadata") || !present.has("events") || !present.has("workspace_grant")) {
      throw corruptStore("Local database schema is incomplete");
    }
    const version = this.database.prepare("SELECT value FROM metadata WHERE key = 'schema_version'").get() as { value: string } | undefined;
    if (version && !supportedSchemaVersion(version.value)) {
      throw corruptStore("Local database schema version is unsupported");
    }
    const folderMarker = this.database.prepare("SELECT value FROM metadata WHERE key = ?")
      .get(LOCAL_FOLDER_PROFILE_MARKER) as { value: string } | undefined;
    if (version?.value === LOCAL_FOLDER_PROFILE_VERSION ? folderMarker?.value !== "1" : folderMarker !== undefined)
      throw corruptStore("Local database folder migration marker is invalid");
    const marker = this.database.prepare("SELECT value FROM metadata WHERE key = 'legacy_migration_complete'").get() as { value: string } | undefined;
    if (marker) {
      if (marker.value !== "1" || !supportedSchemaVersion(version?.value)) {
        throw corruptStore("Local database metadata is invalid");
      }
      this.validateDatabase();
      return revision;
    }
    this.assertRequiredIndexes();
    this.validateProviderSelectionMetadata();
    const records = this.database.prepare("SELECT 1 FROM events UNION ALL SELECT 1 FROM workspace_grant LIMIT 1").get();
    if (records) throw corruptStore("Local database is populated without a migration marker");
  }

  private hasArchivedMigrationEvidence(): boolean {
    const archived = join(this.storageDirectory, "legacy");
    return existsSync(join(archived, "thread-events.json")) || existsSync(join(archived, "workspace-grant.json"));
  }

  private archiveLegacyFilesAfterCommit(): void {
    const sourceNames = ["thread-events.json", "workspace-grant.json"];
    const archiveDirectory = join(this.storageDirectory, "legacy");
    for (const name of sourceNames) {
      const sourcePath = join(this.storageDirectory, name);
      const archivePath = join(archiveDirectory, name);
      if (!existsSync(sourcePath)) continue;
      mkdirSync(archiveDirectory, { recursive: true, mode: 0o700 });
      if (existsSync(archivePath)) {
        const sourceBytes = readFileSync(sourcePath);
        const archiveBytes = readFileSync(archivePath);
        if (!sourceBytes.equals(archiveBytes)) throw corruptStore("Legacy migration evidence conflicts with its archive");
        continue;
      }
      renameSync(sourcePath, archivePath);
    }
  }
}

function parseStoredPlatformEvent(json: string): PlatformEvent {
  try { return PlatformEventSchema.parse(JSON.parse(json)); }
  catch { throw corruptStore("Stored platform event is invalid"); }
}

function parseLifecycleEvent(event: unknown): LifecycleEvent {
  try { return LifecycleEventSchema.parse(event); }
  catch { throw corruptStore("Lifecycle event is invalid"); }
}

function parseStoredLifecycleEvent(json: string): LifecycleEvent {
  try { return LifecycleEventSchema.parse(JSON.parse(json)); }
  catch { throw corruptStore("Stored lifecycle event is invalid"); }
}



function isTerminal(event: LifecycleEvent): boolean {
  return event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted";
}

function validateReplayLimit(limit: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_REPLAY_LIMIT) {
    throw new EventStoreError("invalid_replay_limit", `Replay limit must be between 1 and ${MAX_REPLAY_LIMIT}`);
  }
}

function corruptStore(message: string): LocalPersistenceError {
  return new LocalPersistenceError("corrupt", message);
}

function sanitizeOpenError(error: unknown): Error {
  if (error instanceof LocalPersistenceError) return error;
  if (error instanceof EventStoreError) {
    return new LocalPersistenceError("corrupt", error.message);
  }
  return new LocalPersistenceError("unavailable", "Local persistence could not be opened safely");
}
