import { LocalFilesystemWorkspaceIdentitySchema } from "./local-workspace-grant.js";
import { LocalWorkspaceGrantRecords } from "./local-workspace-grants.js";
import { readLocalOwnedThread } from "./local-thread-ownership.js";
import { LocalReviewTasks } from "./local-review-tasks.js";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { requestsPreviousPatchReview, APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES, APP_SERVER_PROTOCOL_VERSION, appServerJsonByteLength, isDeviceChat, TurnDiffPayloadSchema, HarnessAdmissionSelectionSchema, type HarnessAdmissionSelection } from "@repo/platform-protocol";
import type Database from "better-sqlite3";
import { EVENT_SCHEMA_VERSION, EventCursorSchema, type EventCursor, PlatformEventSchema, ThreadIdSchema, TurnIdSchema, UserIdSchema, WorkspaceIdSchema, type PlatformEvent } from "@repo/platform-protocol";
import { ThreadSchema, type Thread, TurnAdmissionSchema, type TurnAdmission } from "@repo/platform-protocol/conversation";
import { LifecycleEventSchema, type LifecycleEvent } from "@repo/platform-protocol/lifecycle";
import { EventStoreError, LocalPersistenceError } from "./errors.js";
import { createStableEventFingerprint } from "./fingerprint.js";
import type { AppendEventInput } from "./types.js";
import { readLocalThreadActivity, readLocalThreadParents, readLocalThreadRuntimeSummary, type LocalThreadRuntimeScope } from "./local-thread-runtime-summary.js";
import { RuntimeCredentialReferenceSchema, type RuntimeCredentialReference } from "@repo/platform-protocol/private/runtime-credential-reference";
import { LocalTurnArtifactScopeSchema, type LocalTurnArtifactScope } from "./local-turn-artifact-scope.js";

type AdmissionRow = {
  thread_id: string; request_id: string; workspace_id: string; run_id: string;
  turn_id: string; run_attempt_id: string; item_id: string; fingerprint: string;
  run_event_id: string; turn_event_id: string; prompt_event_id: string;
  credential_acquisition_json: string | null;
};

export type LocalTurnCredentialScope = {
  readonly userId: string; readonly workspaceId: string; readonly threadId: string;
  readonly runId: string; readonly turnId: string; readonly runAttemptId: string;
};

const NativeSelectionReceiptSchema = z.object({
  selection: HarnessAdmissionSelectionSchema.refine((intent) => intent.selection === null),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();

const FolderAnchorSchema = z.object({
  version: z.literal(1),
  identity: LocalFilesystemWorkspaceIdentitySchema,
  grantedAt: z.string().datetime(),
}).strict();
export type LocalFolderAnchor = z.infer<typeof FolderAnchorSchema>;
const FolderReceiptSchema = z.object({
  version: z.literal(1),
  admissionSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  terminalSha256: z.string().regex(/^[0-9a-f]{64}$/u),
  anchor: FolderAnchorSchema,
}).strict();
export const LOCAL_FOLDER_PROFILE_VERSION = "3";
export const LOCAL_FOLDER_PROFILE_MARKER = "native_folder_profile_v1";
const folderPrefix = "native_folder_v1:";
const folderKey = (turnId: string, kind: "anchor" | "receipt") => `${folderPrefix}${turnId}:${kind}`;
function folderDigest(value: unknown): string {
  return createHash("sha256").update(createStableEventFingerprint(value)).digest("hex");
}

const READ_LAST_TURN_EVENT = `SELECT event_json FROM events
  WHERE family = 'lifecycle' AND stream_type = 'turn' AND stream_id = ? AND turn_id = stream_id
  ORDER BY sequence DESC LIMIT 1`;

/** Identity and references only: all product records remain in canonical events. */
export class LocalTurnAdmissions {
  constructor(
    private readonly database: Database.Database,
    private readonly append: (input: AppendEventInput) => PlatformEvent,
    private readonly onAdmitted?: (admission: TurnAdmission) => void,
    private readonly assertNativeSelection?: (admission: TurnAdmission) => void,
  ) {}

  initialize(): void {
    const marker = this.database.prepare("SELECT value FROM metadata WHERE key = 'turn_admission_index_v1'").get() as { value: string } | undefined;
    const table = this.database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'turn_admissions'").get();
    if (marker && (marker.value !== "1" || !table)) throw corrupt("Admission index is missing or unsupported");
    if (!table) {
      const history = this.database.prepare("SELECT event_json FROM events WHERE family = 'platform' AND stream_type = 'run' AND sequence = 1").iterate() as Iterable<{ event_json: string }>;
      for (const { event_json } of history) {
        const event = PlatformEventSchema.parse(JSON.parse(event_json));
        if (event.type === "run.created" && event.producer.kind === "runtime_kernel" && event.producer.id === "local-admission") {
          throw corrupt("Canonical admission history has no matching index");
        }
      }
    }
    if (!marker) {
      if (table) throw corrupt("Admission index has no migration marker");
      this.database.transaction(() => {
        this.database.exec(`CREATE TABLE turn_admissions (
          thread_id TEXT NOT NULL, request_id TEXT NOT NULL, workspace_id TEXT NOT NULL,
          run_id TEXT NOT NULL UNIQUE, turn_id TEXT NOT NULL UNIQUE, run_attempt_id TEXT NOT NULL UNIQUE, item_id TEXT NOT NULL UNIQUE,
          fingerprint TEXT NOT NULL, run_event_id TEXT NOT NULL UNIQUE,
          turn_event_id TEXT NOT NULL UNIQUE, prompt_event_id TEXT NOT NULL UNIQUE,
          credential_acquisition_json TEXT,
          PRIMARY KEY(thread_id, request_id)
        )`);
        this.database.prepare("INSERT INTO metadata(key,value) VALUES ('turn_admission_index_v1','1')").run();
      }).immediate();
    }
    this.validateSchema();
    const rows = this.database.prepare("SELECT * FROM turn_admissions").iterate() as Iterable<AdmissionRow>;
    for (const row of rows) this.reconstruct(row);
    const folderMetadata = this.database.prepare(`
      SELECT key FROM metadata WHERE substr(key, 1, ?) = ?
    `).iterate(folderPrefix.length, folderPrefix) as Iterable<{ key: string }>;
    for (const { key } of folderMetadata) {
      const [turnId, kind, extra] = key.slice(folderPrefix.length).split(":");
      if (!turnId || (kind !== "anchor" && kind !== "receipt") || extra !== undefined ||
          this.getByTurn(turnId)?.run.executionCapability !== "folder_read_only")
        throw corrupt("Folder metadata has no matching admission");
    }
    const unindexed = this.database.prepare(`SELECT e.event_json FROM events e LEFT JOIN turn_admissions a ON a.run_event_id = e.event_id
      WHERE e.family = 'platform' AND e.stream_type = 'run' AND e.sequence = 1 AND a.run_event_id IS NULL`).iterate() as Iterable<{ event_json: string }>;
    for (const { event_json } of unindexed) {
      const event = PlatformEventSchema.parse(JSON.parse(event_json));
      if (event.type === "run.created" && event.producer.kind === "runtime_kernel" && event.producer.id === "local-admission") {
        throw corrupt("Canonical admission history has no matching index entry");
      }
    }
  }

  /** External reviewers have their own provider identity. Never copy a native
   * credential into their admission or relax the native child graph checks. */
  admitReviewChild(parentTurnId: TurnAdmission["turn"]["id"], input: TurnAdmission,
    review: { patch: string; account: string | null; focus: string; previous?: string }) {
    return this.database.transaction(() => {
      const parent = this.getByTurn(parentTurnId);
      const child = TurnAdmissionSchema.parse(input);
      const route = child.run.harnessSelection?.selection;
      const targets = parent?.userMessage.type === "user_message" && parent.userMessage.content.reviewTargets;
      const lead = parent?.run.harnessSelection?.selection;
      const nativeBuild = lead === null && parent?.run.mode === "auto_edit" && isDeviceChat(route);
      const savedReview = parent?.run.mode === "review" && (lead?.harness === "claude" || lead?.harness === "opencode") &&
        parent.userMessage.type === "user_message" && typeof parent.userMessage.content.text === "string" &&
        requestsPreviousPatchReview(parent.userMessage.content.text);
      const integrated = lead && lead.instanceId !== "desktop-cli" && ((lead.harness === "codex" && parent?.run.mode === "ask") || savedReview) &&
        (route?.harness === "opencode" || route?.harness === "claude" || route?.harness === "codex") &&
        route.harness !== lead.harness &&
        route.instanceId !== "desktop-cli" && child.run.permissionProfileId === "perm_localagentreview";
      if (!parent || !route || !(nativeBuild || integrated) || !Array.isArray(targets) ||
          !targets.some(value => isDeepStrictEqual(value, route)) ||
          !isDeepStrictEqual(child.run.harnessSelection, { ...parent.run.harnessSelection, selection: route }) ||
          child.run.userId !== parent.run.userId || child.run.workspaceId !== parent.run.workspaceId ||
          child.run.workerId !== parent.run.workerId || child.run.mode !== "plan" ||
          child.run.providerId !== route.harness || child.run.modelId !== route.modelId ||
          child.userMessage.type !== "user_message" || child.userMessage.content.reviewTargets !== undefined ||
          !isDeepStrictEqual(child.userMessage.content.configuration, { mode: "plan", productMode: "ask_always" }) ||
          child.userMessage.content.reviewSource !== parentTurnId)
        throw new EventStoreError("idempotency_conflict", "Review is outside its parent admission");
      const journal = new LocalReviewTasks(this.database);
      const key = reviewKey(parent.runAttemptId, route.harness, review.previous);
      if (review.previous) {
        const prior = journal.list(parent.run.threadId).find(t => t.id === review.previous);
        if (!prior || prior.parent !== parentTurnId || prior.attempt !== parent.runAttemptId ||
            !isDeepStrictEqual(prior.target, route) || !prior.account || prior.account !== review.account ||
            prior.patch !== review.patch || prior.focus !== review.focus ||
            !(prior.state === "completed" && prior.receipt && prior.answer || prior.state === "failed" && prior.retryable))
          throw new EventStoreError("idempotency_conflict", "Review is not eligible for another attempt");
      }
      if (child.run.threadId !== "thr_" + key || child.clientRequestId !== "review-" + key)
        throw new EventStoreError("idempotency_conflict", "Review identity changed");
      const previous = this.findRow(child.run.threadId, child.clientRequestId);
      if (previous) {
        const admission = this.reconstruct(previous);
        if (previous.fingerprint !== requestFingerprint(child) ||
            !isDeepStrictEqual(admission.run.harnessSelection, child.run.harnessSelection))
          throw new EventStoreError("idempotency_conflict", "Review assignment changed");
        return { admission, newlyAdmitted: false };
      }
      this.assertActiveOwnedThread(parent);
      const row = this.database.prepare(READ_LAST_TURN_EVENT).get(parentTurnId) as { event_json: string } | undefined;
      const event = row && LifecycleEventSchema.parse(JSON.parse(row.event_json));
      const source = savedReview && parent.turn.parentTurnId ? this.getByTurn(parent.turn.parentTurnId) : parent;
      if (!source || source.run.threadId !== parent.run.threadId || source.run.userId !== parent.run.userId ||
          source.run.workspaceId !== parent.run.workspaceId || (savedReview && source.turn.id === parentTurnId))
        throw new EventStoreError("idempotency_conflict", "Invalid review patch source");
      const saved = this.database.prepare(`SELECT event_json FROM events
        WHERE family='lifecycle' AND stream_type='turn' AND stream_id=? AND turn_id=stream_id
          AND json_extract(event_json,'$.type')='turn.diff_updated'
        ORDER BY sequence DESC LIMIT 1`).get(source.turn.id) as { event_json: string } | undefined;
      const update = saved && LifecycleEventSchema.parse(JSON.parse(saved.event_json));
      const diff = update?.type === "turn.diff_updated" && TurnDiffPayloadSchema.safeParse(update.payload.diff);
      if (!event || event.runAttemptId !== parent.runAttemptId || event.threadId !== parent.run.threadId ||
          event.producer.id !== parent.run.workerId ||
          Boolean(review.previous) !== ["turn.completed", "turn.interrupted", "turn.failed"].includes(event.type) ||
          !diff || !diff.success || diff.data.turnId !== source.turn.id || !diff.data.patch.trim() ||
          update?.producer.kind !== "runtime_kernel" || update.producer.id !== source.run.workerId ||
          update.runAttemptId !== source.runAttemptId || update.threadId !== source.run.threadId)
        throw new EventStoreError("idempotency_conflict", "Review requires an active build with a saved diff");
      const thread = ThreadSchema.parse({
        id: child.run.threadId, parentThreadId: parent.run.threadId,
        userId: parent.run.userId, workspaceId: parent.run.workspaceId,
        title: route.harness + " review · " + route.modelId, titleSource: "user",
        status: "active", pinnedAt: null, archivedAt: null, activeRunId: null, activeLeafItemId: null,
        createdAt: child.run.createdAt, updatedAt: child.run.createdAt, lastEventSequence: 1,
      });
      if (createHash("sha256").update(diff.data.patch).digest("hex") !== review.patch)
        throw new EventStoreError("idempotency_conflict", "Review patch changed");
      this.appendChildThread(thread);
      journal.insert({
        ...review, id: key, parent: parentTurnId, attempt: parent.runAttemptId, source: source.turn.id,
        user: parent.run.userId, thread: parent.run.threadId, workspace: parent.run.workspaceId,
        target: route, child: child.turn.id, childAttempt: child.runAttemptId, state: "queued",
      });
      return this.admitWithin(child);
    }).immediate();
  }

  createChildWithin(thread: Thread, admission: TurnAdmission, parent: LocalTurnArtifactScope) {
    if (!this.database.inTransaction) throw new LocalPersistenceError("unavailable", "Child creation requires the admission transaction");
    const credential = this.readCredentialAcquisition(parent);
    if (!credential || admission.run.threadId !== thread.id || admission.run.mode !== "plan" ||
        thread.userId !== parent.userId || thread.workspaceId !== parent.workspaceId)
      throw new EventStoreError("idempotency_conflict", "Child admission must inherit its Native parent");
    this.appendChildThread(thread);
    return this.admitWithin(admission, credential);
  }

  private appendChildThread(thread: Thread) {
    this.append({
      threadId: thread.id, workspaceId: thread.workspaceId, runId: null, scopeType: "thread", scopeId: thread.id,
      type: "thread.created", payload: { thread: ThreadSchema.parse(thread) }, idempotencyKey: `thread-created:${thread.id}`,
      producer: { kind: "runtime_kernel", id: "local-subagent" }, schemaVersion: EVENT_SCHEMA_VERSION,
    });
  }

  admit(input: TurnAdmission, credentialAcquisition?: RuntimeCredentialReference | null, folderAnchor?: LocalFolderAnchor): { admission: TurnAdmission; newlyAdmitted: boolean } {
    return this.database.transaction(() => this.admitWithin(input, credentialAcquisition, folderAnchor)).immediate();
  }

  /** Same-writer synchronous composition seam; the caller owns the entire
   * immediate transaction, including any queue/preparation compare-and-swap. */
  admitWithin(input: TurnAdmission, credentialAcquisition?: RuntimeCredentialReference | null, folderAnchor?: LocalFolderAnchor): { admission: TurnAdmission; newlyAdmitted: boolean } {
    if (!this.database.inTransaction)
      throw new LocalPersistenceError("unavailable", "Atomic local admission requires the existing SQLite writer transaction");
    const candidate = TurnAdmissionSchema.parse(input);
    const fingerprint = requestFingerprint(candidate);
    const nativeSelection = candidate.run.harnessSelection?.selection === null && !isDelegated(candidate)
      ? candidate.run.harnessSelection : undefined;
    const existing = this.findRow(candidate.run.threadId, candidate.clientRequestId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new EventStoreError("idempotency_conflict", "Admission request key has different content or configuration");
      const admission = this.reconstruct(existing);
      if (nativeSelection && !isDeepStrictEqual(admission.run.harnessSelection, nativeSelection))
        throw new EventStoreError("idempotency_conflict", "Admission request key has a different saved agent selection");
      return { admission, newlyAdmitted: false };
    }
    const folder = candidate.run.executionCapability === "folder_read_only";
    if (folder !== (folderAnchor !== undefined) || (folder && (
      candidate.run.mode !== "plan" || isDelegated(candidate)
    ))) throw corrupt("Folder admission requires its original private grant");
    if (folderAnchor) {
      const anchor = FolderAnchorSchema.parse(folderAnchor);
      const grant = new LocalWorkspaceGrantRecords(this.database).read(candidate.run.workspaceId);
      if (!grant || grant.version !== 3 || grant.grant.readiness !== "ready" ||
          grant.grant.grantedAt !== anchor.grantedAt ||
          folderDigest(grant.filesystemIdentity) !== folderDigest(anchor.identity)) {
        throw new EventStoreError("idempotency_conflict", "Folder grant changed before admission");
      }
      const version = this.database.prepare("SELECT value FROM metadata WHERE key = 'schema_version'")
        .get() as { value: string } | undefined;
      if (version?.value === "2") {
        this.database.prepare("INSERT INTO metadata(key,value) VALUES (?, '1')").run(LOCAL_FOLDER_PROFILE_MARKER);
        this.database.prepare("UPDATE metadata SET value = ? WHERE key = 'schema_version'").run(LOCAL_FOLDER_PROFILE_VERSION);
      } else if (version?.value !== LOCAL_FOLDER_PROFILE_VERSION) throw corrupt("Folder profile migration is unavailable");
      this.database.prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
        .run(folderKey(candidate.turn.id, "anchor"), JSON.stringify(anchor));
    }
    this.assertActiveOwnedThread(candidate);
    if (!isDelegated(candidate)) this.assertNativeSelection?.(candidate);
    // Retries above retain the original private capture, even when today's
    // credential selection differs. Capture is not part of public request identity.
    const credential = credentialAcquisition == null ? null : RuntimeCredentialReferenceSchema.parse(credentialAcquisition);
    if (credential && (isDelegated(candidate) || credential.providerId !== candidate.run.providerId))
      throw new EventStoreError("idempotency_conflict", "Credential reference does not match the Native admission");
    const prior = this.database.prepare("SELECT * FROM turn_admissions WHERE thread_id = ?").all(candidate.run.threadId) as AdmissionRow[];
    if (prior.length && this.database.prepare(`SELECT 1 FROM events WHERE family='platform' AND stream_type='thread'
        AND stream_id=? AND sequence=1 AND json_extract(event_json,'$.producer.id')='local-subagent'`).get(candidate.run.threadId))
      throw new EventStoreError("idempotency_conflict", "An attached thread accepts only its original task");
    const readLast = this.database.prepare(READ_LAST_TURN_EVENT);
    for (const row of prior) {
      const last = readLast.get(row.turn_id) as { event_json: string } | undefined;
      const event = last ? LifecycleEventSchema.parse(JSON.parse(last.event_json)) : null;
      if (event) this.assertLifecycleIdentity(event);
      if (!event || !["turn.completed", "turn.failed", "turn.interrupted"].includes(event.type)) {
        throw new EventStoreError("idempotency_conflict", "Thread has an unsettled admitted Turn");
      }
      if (this.readFolderAnchor(row.turn_id) && !this.hasFolderClosure(row.turn_id)) {
        throw new EventStoreError("folder_closure_unconfirmed", "Earlier folder Plan resource closure is unconfirmed");
      }
    }
    const scope = { threadId: candidate.run.threadId, userId: candidate.run.userId, workspaceId: candidate.run.workspaceId };
    const parents = readLocalThreadParents(this.database, scope, this.readThreadSummary(scope));
    if (candidate.turn.parentTurnId !== parents.parentTurnId || candidate.userMessage.parentItemId !== parents.parentItemId) {
      throw new EventStoreError("idempotency_conflict", "Local conversation changed before admission");
    }
    const duplicate = this.database.prepare(`SELECT 1 FROM turn_admissions WHERE run_id = ? OR turn_id = ? OR run_attempt_id = ? OR item_id = ?
      UNION ALL SELECT 1 FROM events WHERE (family = 'platform' AND (
        (stream_type = 'run' AND stream_id = ?) OR json_extract(event_json, '$.payload.turn.id') = ?
        OR json_extract(event_json, '$.payload.item.id') = ?)) OR (family = 'lifecycle' AND turn_id = ?) LIMIT 1`)
      .get(candidate.run.id, candidate.turn.id, candidate.runAttemptId, candidate.userMessage.id,
        candidate.run.id, candidate.turn.id, candidate.userMessage.id, candidate.turn.id);
    if (duplicate) throw new EventStoreError("event_id_conflict", "Admission identity already has canonical history");
    const base = {
      threadId: candidate.run.threadId, workspaceId: candidate.run.workspaceId, runId: candidate.run.id,
      scopeType: "run" as const, scopeId: candidate.run.id,
      producer: { kind: "runtime_kernel" as const, id: "local-admission" }, schemaVersion: EVENT_SCHEMA_VERSION as 1,
    };
    // These are envelopes for runtime-supplied canonical records, never lifecycle decisions.
    // Older Desktop readers interpret any Run selection as delegated. Keep the
    // existing Native event and admission index readable by those versions.
    const persistedRun = { ...candidate.run };
    if (nativeSelection) delete persistedRun.harnessSelection;
    const run = this.append({ ...base, type: "run.created", payload: { run: persistedRun }, idempotencyKey: `admission:${candidate.run.id}:run` });
    const turn = this.append({ ...base, type: "turn.started", payload: { turn: candidate.turn }, idempotencyKey: `admission:${candidate.run.id}:turn` });
    const prompt = this.append({ ...base, type: "item.completed", payload: { item: candidate.userMessage }, idempotencyKey: `admission:${candidate.run.id}:prompt` });
    this.database.prepare(`INSERT INTO turn_admissions(thread_id,request_id,workspace_id,run_id,turn_id,run_attempt_id,item_id,fingerprint,run_event_id,turn_event_id,prompt_event_id,credential_acquisition_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(candidate.run.threadId, candidate.clientRequestId, candidate.run.workspaceId,
        candidate.run.id, candidate.turn.id, candidate.runAttemptId, candidate.userMessage.id, fingerprint, run.eventId, turn.eventId, prompt.eventId,
        credential === null ? null : JSON.stringify(credential));
    const saved = this.findRow(candidate.run.threadId, candidate.clientRequestId);
    if (!saved) throw corrupt("Admission receipt was not stored");
    if (nativeSelection) {
      this.database.prepare("INSERT INTO metadata(key,value) VALUES (?,?)").run(nativeSelectionReceiptKey(saved), JSON.stringify({
        selection: nativeSelection,
        fingerprint: nativeSelectionFingerprint(saved, nativeSelection),
      }));
    }
    const admission = this.reconstruct(saved);
    this.onAdmitted?.(admission);
    return { admission, newlyAdmitted: true };
  }

  readFolderAnchor(turnId: string): LocalFolderAnchor | null {
    const row = this.database.prepare("SELECT value FROM metadata WHERE key = ?")
      .get(folderKey(TurnIdSchema.parse(turnId), "anchor")) as { value: string } | undefined;
    return row ? FolderAnchorSchema.parse(JSON.parse(row.value)) : null;
  }

  hasFolderClosure(turnId: string): boolean {
    const saved = this.getByTurn(turnId);
    return saved?.run.executionCapability === "folder_read_only" && Boolean(
      this.database.prepare("SELECT 1 FROM metadata WHERE key = ?")
        .get(folderKey(turnId, "receipt")),
    );
  }

  recordFolderClosure(input: TurnAdmission, anchor: LocalFolderAnchor, terminal: LifecycleEvent): void {
    this.database.transaction(() => {
      const saved = this.getByTurn(input.turn.id);
      const row = this.database.prepare(READ_LAST_TURN_EVENT)
        .get(input.turn.id) as { event_json: string } | undefined;
      if (!saved || saved.run.executionCapability !== "folder_read_only" ||
          folderDigest(saved) !== folderDigest(input) || folderDigest(this.readFolderAnchor(input.turn.id)) !== folderDigest(anchor) ||
          !row || !["turn.completed", "turn.failed", "turn.interrupted"].includes(terminal.type) ||
          folderDigest(LifecycleEventSchema.parse(JSON.parse(row.event_json))) !== folderDigest(terminal))
        throw corrupt("Folder resource settlement differs from canonical history");
      const value = JSON.stringify(FolderReceiptSchema.parse({
        version: 1, admissionSha256: folderDigest(saved), terminalSha256: folderDigest(terminal), anchor,
      }));
      const key = folderKey(input.turn.id, "receipt");
      const prior = this.database.prepare("SELECT value FROM metadata WHERE key = ?").get(key) as { value: string } | undefined;
      if (prior) {
        if (prior.value !== value) throw corrupt("Folder resource settlement is immutable");
      } else this.database.prepare("INSERT INTO metadata(key,value) VALUES (?,?)").run(key, value);
    }).immediate();
  }

  findByRequest(threadId: string, clientRequestId: string): TurnAdmission | null {
    ThreadIdSchema.parse(threadId);
    const requestId = TurnAdmissionSchema.innerType().shape.clientRequestId.parse(clientRequestId);
    const row = this.findRow(threadId, requestId);
    return row ? this.reconstruct(row) : null;
  }

  getByTurn(turnId: string): TurnAdmission | null {
    TurnIdSchema.parse(turnId);
    const row = this.database.prepare("SELECT * FROM turn_admissions WHERE turn_id = ?").get(turnId) as AdmissionRow | undefined;
    return row ? this.reconstruct(row) : null;
  }

  /** Identity proof for a graph read whose exact scope was authorized by its caller. */
  readGraphWorkerId(input: LocalTurnArtifactScope): string | null {
    const scope = LocalTurnArtifactScopeSchema.parse(input);
    const row = this.database.prepare(`SELECT * FROM turn_admissions
      WHERE turn_id=? AND thread_id=? AND workspace_id=? AND run_id=? AND run_attempt_id=?`)
      .get(scope.turnId, scope.threadId, scope.workspaceId, scope.runId, scope.runAttemptId) as AdmissionRow | undefined;
    if (!row) return null;
    try {
      const admission = this.readCanonicalAdmission(row);
      this.assertAdmissionFingerprint(row, admission);
      const { run, turn, runAttemptId, userMessage } = admission;
      if (run.userId !== scope.userId || run.workspaceId !== scope.workspaceId ||
          run.threadId !== scope.threadId || run.id !== scope.runId ||
          turn.id !== scope.turnId || runAttemptId !== scope.runAttemptId ||
          userMessage.type !== "user_message" || isDelegated(admission)) return null;
      return run.workerId;
    } catch { throw corrupt("Admission index does not match canonical history"); }
  }

  /** Private exact-attempt metadata. A legacy NULL is not execution authority. */
  readCredentialAcquisition(input: LocalTurnCredentialScope): Readonly<RuntimeCredentialReference> | null {
    const scope = LocalTurnArtifactScopeSchema.parse(input);
    return this.database.transaction(() => {
      const row = this.database.prepare("SELECT * FROM turn_admissions WHERE turn_id = ?").get(scope.turnId) as AdmissionRow | undefined;
      if (!row) throw new EventStoreError("idempotency_conflict", "Credential admission scope does not match canonical history");
      const admission = this.reconstruct(row);
      if (admission.run.userId !== scope.userId || admission.run.workspaceId !== scope.workspaceId ||
          admission.run.threadId !== scope.threadId || admission.run.id !== scope.runId ||
          admission.turn.id !== scope.turnId || admission.runAttemptId !== scope.runAttemptId)
        throw new EventStoreError("idempotency_conflict", "Credential admission scope does not match canonical history");
      readLocalOwnedThread(this.database, scope, false);
      return this.parseCredentialAcquisition(row, admission);
    })();
  }

  /** Lost-ACK adoption must match the original four-field capture exactly. */
  matchesCredentialAcquisition(scope: LocalTurnCredentialScope, expected: RuntimeCredentialReference): boolean {
    const captured = RuntimeCredentialReferenceSchema.parse(expected);
    const saved = this.readCredentialAcquisition(scope);
    return saved !== null && saved.connectionId === captured.connectionId && saved.providerId === captured.providerId &&
      saved.ownerGeneration === captured.ownerGeneration && saved.tokenMaterialVersion === captured.tokenMaterialVersion;
  }

  readThreadSummary(input: LocalThreadRuntimeScope) {
    const scope = {
      threadId: ThreadIdSchema.parse(input.threadId),
      userId: UserIdSchema.parse(input.userId),
      workspaceId: WorkspaceIdSchema.parse(input.workspaceId),
    };
    const rows = this.database.prepare(`SELECT a.* FROM turn_admissions a
      JOIN events e ON e.event_id = a.run_event_id WHERE a.thread_id = ?
      ORDER BY e.insertion_order`).iterate(scope.threadId) as Iterable<AdmissionRow>;
    const reconstruct = (row: AdmissionRow) => this.reconstruct(row);
    function* admissions() {
      for (const row of rows) yield reconstruct(row);
    }
    return readLocalThreadRuntimeSummary(this.database, scope, admissions());
  }

  readThreadActivity(scope: LocalThreadRuntimeScope) {
    const row = this.database.prepare(`SELECT a.* FROM turn_admissions a
      JOIN events e ON e.event_id = a.run_event_id WHERE a.thread_id = ?
      ORDER BY e.insertion_order DESC LIMIT 1`).get(scope.threadId) as AdmissionRow | undefined;
    return row ? readLocalThreadActivity(this.database, scope, this.reconstruct(row)) : undefined;
  }

  /** Private startup enumeration: records stay in their canonical event streams.
   * The exclusive persistence owner must finish reconciliation before commands. */
  listForRecovery(input: { afterCursor: EventCursor | null; limit: number }): {
    admissions: readonly TurnAdmission[]; nextCursor: EventCursor | null;
  } {
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 25) {
      throw new EventStoreError("invalid_replay_limit", "Recovery admission limit must be between 1 and 25");
    }
    let afterOrder = 0;
    if (input.afterCursor !== null) {
      const cursor = EventCursorSchema.parse(input.afterCursor);
      const anchor = this.database.prepare(`SELECT e.insertion_order FROM turn_admissions a
        JOIN events e ON e.event_id = a.run_event_id WHERE e.cursor = ?`).get(cursor) as { insertion_order: number } | undefined;
      if (!anchor) throw new EventStoreError("cursor_not_found", "Recovery cursor does not identify an admission");
      afterOrder = anchor.insertion_order;
    }
    const rows = this.database.prepare(`SELECT a.*, e.cursor AS recovery_cursor FROM turn_admissions a
      JOIN events e ON e.event_id = a.run_event_id WHERE e.insertion_order > ?
      ORDER BY e.insertion_order LIMIT ?`).all(afterOrder, input.limit) as (AdmissionRow & { recovery_cursor: string })[];
    const admissions: TurnAdmission[] = [];
    let bytes = 0;
    let nextCursor: EventCursor | null = null;
    for (const row of rows) {
      const admission = this.reconstruct(row);
      const size = appServerJsonByteLength(admission);
      if (bytes + size > APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES) {
        if (!admissions.length) throw new EventStoreError("history_row_too_large", "Recovery admission exceeds the supported byte budget");
        break;
      }
      admissions.push(admission);
      bytes += size;
      nextCursor = EventCursorSchema.parse(row.recovery_cursor);
    }
    return { admissions, nextCursor };
  }

  listByThread(input: { threadId: string; afterCursor: EventCursor | null; limit: number; latest?: boolean; maxBytes?: number }): {
    admissions: readonly TurnAdmission[]; nextCursor: EventCursor | null; hasEarlier?: boolean;
  } {
    ThreadIdSchema.parse(input.threadId);
    const maxBytes = input.maxBytes ?? APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES;
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > APP_SERVER_DEFAULT_MAX_RESPONSE_BYTES)
      throw new EventStoreError("invalid_replay_byte_budget", "Admission history byte budget is invalid");
    if (!Number.isSafeInteger(input.limit) || input.limit < 1 || input.limit > 1_000) {
      throw new EventStoreError("invalid_replay_limit", "Admission history limit must be between 1 and 1000");
    }
    if (input.latest && input.afterCursor !== null) {
      throw new EventStoreError("cursor_conflict", "Latest admission history cannot be combined with an after cursor");
    }
    let afterOrder = 0;
    if (input.afterCursor !== null) {
      const cursor = EventCursorSchema.parse(input.afterCursor);
      const anchor = this.database.prepare(`SELECT e.insertion_order FROM turn_admissions a JOIN events e ON e.event_id = a.run_event_id
        WHERE a.thread_id = ? AND e.cursor = ?`).get(input.threadId, cursor) as { insertion_order: number } | undefined;
      if (!anchor) throw new EventStoreError("cursor_not_found", "Admission cursor does not belong to the requested Thread");
      afterOrder = anchor.insertion_order;
    }
    // One extra identity proves earlier history. Only bounded candidate rows are
    // reconstructed; timestamps never replace canonical event insertion order.
    const rows = (input.latest
      ? this.database.prepare(`SELECT a.*, e.cursor AS history_cursor FROM turn_admissions a JOIN events e ON e.event_id = a.run_event_id
        WHERE a.thread_id = ? ORDER BY e.insertion_order DESC LIMIT ?`).all(input.threadId, input.limit + 1)
      : this.database.prepare(`SELECT a.*, e.cursor AS history_cursor FROM turn_admissions a JOIN events e ON e.event_id = a.run_event_id
      WHERE a.thread_id = ? AND e.insertion_order > ? ORDER BY e.insertion_order LIMIT ?`)
      .all(input.threadId, afterOrder, input.limit)) as (AdmissionRow & { history_cursor: string })[];
    const selected: { admission: TurnAdmission; cursor: EventCursor }[] = [];
    let admissionBytes = 0;
    for (const row of rows.slice(0, input.limit)) {
      const admission = this.reconstruct(row);
      const cursor = EventCursorSchema.parse(row.history_cursor);
      const nextCursor = input.latest ? selected[0]?.cursor ?? cursor : cursor;
      const frameBytes = appServerJsonByteLength({
        protocolVersion: APP_SERVER_PROTOCOL_VERSION, method: "thread/history", ok: true,
        result: { admissions: [], nextCursor, ...(input.latest ? { hasEarlier: false } : {}) },
      });
      const bytes = appServerJsonByteLength(admission) + (selected.length ? 1 : 0);
      if (frameBytes + admissionBytes + bytes > maxBytes) {
        if (!selected.length) {
          throw new EventStoreError("history_row_too_large", "The next history Turn exceeds the supported response byte budget");
        }
        break;
      }
      admissionBytes += bytes;
      selected.push({ admission, cursor });
    }
    if (input.latest) selected.reverse();
    return {
      admissions: selected.map(({ admission }) => admission),
      nextCursor: selected.at(-1)?.cursor ?? null,
      ...(input.latest ? { hasEarlier: rows.length > selected.length } : {}),
    };
  }

  assertLifecycleIdentity(event: LifecycleEvent): void {
    const row = this.database.prepare("SELECT thread_id, run_attempt_id FROM turn_admissions WHERE turn_id = ?").get(event.turnId) as Pick<AdmissionRow, "thread_id" | "run_attempt_id"> | undefined;
    if (row && (row.thread_id !== event.threadId || row.run_attempt_id !== event.runAttemptId)) {
      throw new EventStoreError("corrupt_event_stream", "Lifecycle envelope does not match the admitted Thread and Run Attempt");
    }
    if (event.type === "delegation.observed" && event.payload.reviewChild) {
      const child = event.payload.reviewChild;
      const key = reviewKey(event.runAttemptId, event.payload.provider);
      const saved = this.findRow("thr_" + key, "review-" + key);
      if (!row || !saved || saved.thread_id !== child.threadId || saved.turn_id !== child.turnId ||
          saved.run_id !== child.runId || saved.run_attempt_id !== child.runAttemptId)
        throw new EventStoreError("corrupt_event_stream", "Review receipt does not match the admitted child attempt");
    }
    if (event.type === "run_attempt.started" &&
        (event.payload.executionCapability === "folder_read_only") !== Boolean(row && this.readFolderAnchor(event.turnId)))
      throw new EventStoreError("corrupt_event_stream", "Folder opening event does not match its original admission");
    if ((event.type === "turn.diff_updated" || event.type === "workspace.snapshot_captured") &&
        row && this.readFolderAnchor(event.turnId))
      throw new EventStoreError("corrupt_event_stream", "Folder Plan does not publish Git artifacts");
  }

  private validateSchema(): void {
    const columns = this.database.pragma("table_info(turn_admissions)") as { name: string; type: string; pk: number; notnull: number; dflt_value: unknown }[];
    const expected = ["thread_id", "request_id", "workspace_id", "run_id", "turn_id", "run_attempt_id", "item_id", "fingerprint", "run_event_id", "turn_event_id", "prompt_event_id"];
    const credential = columns.find((column) => column.name === "credential_acquisition_json");
    if (columns.length !== expected.length + 1 || !credential || credential.type.toUpperCase() !== "TEXT" ||
        credential.notnull !== 0 || credential.pk !== 0 || credential.dflt_value !== null ||
        expected.some((name) => !columns.some((column) => column.name === name && column.type.toUpperCase() === "TEXT" && column.notnull === 1))
      || columns.find(({ name }) => name === "thread_id")?.pk !== 1 || columns.find(({ name }) => name === "request_id")?.pk !== 2
      || columns.filter(({ pk }) => pk > 0).length !== 2) throw corrupt("Admission index columns or primary key are incompatible");
    const indexes = this.database.pragma("index_list(turn_admissions)") as { name: string; unique: number; partial: number }[];
    const keys = indexes.filter((index) => index.unique === 1 && index.partial === 0).map((index) => {
      const escaped = index.name.replaceAll("'", "''");
      return (this.database.pragma(`index_info('${escaped}')`) as { name: string }[]).map(({ name }) => name).join(",");
    });
    if (["thread_id,request_id", "run_id", "turn_id", "run_attempt_id", "item_id", "run_event_id", "turn_event_id", "prompt_event_id"].some((key) => !keys.includes(key))) {
      throw corrupt("Admission index uniqueness constraints are incomplete");
    }
  }

  private assertActiveOwnedThread(candidate: TurnAdmission): void {
    readLocalOwnedThread(this.database, { threadId: candidate.run.threadId, userId: candidate.run.userId, workspaceId: candidate.run.workspaceId });
  }

  private findRow(threadId: string, requestId: string): AdmissionRow | undefined {
    return this.database.prepare("SELECT * FROM turn_admissions WHERE thread_id = ? AND request_id = ?").get(threadId, requestId) as AdmissionRow | undefined;
  }

  private reconstruct(row: AdmissionRow): TurnAdmission {
    try {
      const admission = this.readCanonicalAdmission(row);
      const lifecycleRows = this.database.prepare("SELECT event_json FROM events WHERE family = 'lifecycle' AND stream_type = 'turn' AND stream_id = ? AND turn_id = stream_id").iterate(row.turn_id) as Iterable<{ event_json: string }>;
      for (const saved of lifecycleRows) this.assertLifecycleIdentity(LifecycleEventSchema.parse(JSON.parse(saved.event_json)));
      this.assertAdmissionFingerprint(row, admission);
      this.parseCredentialAcquisition(row, admission);
      const selectionReceipt = this.database.prepare("SELECT value FROM metadata WHERE key = ?")
        .get(nativeSelectionReceiptKey(row)) as { value: string } | undefined;
      const confirmed = selectionReceipt
        ? restoreNativeSelection(admission, row, selectionReceipt.value)
        : admission;
      const anchor = this.readFolderAnchor(admission.turn.id);
      if ((admission.run.executionCapability === "folder_read_only") !== (anchor !== null))
        throw corrupt("Folder admission anchor is inconsistent");
      const receiptRow = this.database.prepare("SELECT value FROM metadata WHERE key = ?")
        .get(folderKey(admission.turn.id, "receipt")) as { value: string } | undefined;
      if (receiptRow) {
        const receipt = FolderReceiptSchema.parse(JSON.parse(receiptRow.value));
        const terminalRow = this.database.prepare(READ_LAST_TURN_EVENT)
          .get(admission.turn.id) as { event_json: string } | undefined;
        const terminal = terminalRow && LifecycleEventSchema.parse(JSON.parse(terminalRow.event_json));
        if (!anchor || !terminal || !["turn.completed", "turn.failed", "turn.interrupted"].includes(terminal.type) ||
            receipt.admissionSha256 !== folderDigest(confirmed) || receipt.terminalSha256 !== folderDigest(terminal) ||
            folderDigest(receipt.anchor) !== folderDigest(anchor))
          throw corrupt("Folder resource settlement is inconsistent");
      }
      return confirmed;
    } catch { throw corrupt("Admission index does not match canonical history"); }
  }

  private readCanonicalAdmission(row: AdmissionRow): TurnAdmission {
    const events = [row.run_event_id, row.turn_event_id, row.prompt_event_id].map((id) => {
      const stored = this.database.prepare("SELECT event_json FROM events WHERE family = 'platform' AND event_id = ?").get(id) as { event_json: string } | undefined;
      if (!stored) throw corrupt("Admission event reference is missing");
      return PlatformEventSchema.parse(JSON.parse(stored.event_json));
    });
    const [run, turn, prompt] = events;
    if (run?.type !== "run.created" || turn?.type !== "turn.started" || prompt?.type !== "item.completed") throw corrupt("Admission references have invalid event types");
    if (events.some((event, index) => event.sequence !== index + 1 || event.threadId !== row.thread_id || event.workspaceId !== row.workspace_id
      || event.runId !== row.run_id || event.scopeType !== "run" || event.scopeId !== row.run_id || event.producer.kind !== "runtime_kernel")) throw corrupt("Admission references have inconsistent identities");
    return TurnAdmissionSchema.parse({ clientRequestId: row.request_id, run: run.payload.run, turn: turn.payload.turn,
      runAttemptId: row.run_attempt_id, userMessage: prompt.payload.item });
  }

  private assertAdmissionFingerprint(row: AdmissionRow, admission: TurnAdmission): void {
    if (admission.run.id !== row.run_id || admission.turn.id !== row.turn_id || admission.userMessage.id !== row.item_id || requestFingerprint(admission) !== row.fingerprint) throw corrupt("Admission fingerprint is inconsistent");
  }

  private parseCredentialAcquisition(row: AdmissionRow, admission: TurnAdmission): Readonly<RuntimeCredentialReference> | null {
    if (row.credential_acquisition_json === null) return null;
    try {
      if (typeof row.credential_acquisition_json !== "string") throw corrupt("Credential reference is not stored text");
      const reference = RuntimeCredentialReferenceSchema.parse(JSON.parse(row.credential_acquisition_json));
      if (isDelegated(admission) || reference.providerId !== admission.run.providerId)
        throw corrupt("Credential reference differs from canonical Native ownership");
      return Object.freeze(reference);
    } catch { throw corrupt("Stored credential reference does not match its canonical Native admission"); }
  }
}

function reviewKey(attempt: TurnAdmission["runAttemptId"], provider: string, previous?: string): string {
  return createHash("sha256").update(JSON.stringify(previous ? [attempt, provider, previous] : [attempt, provider])).digest("hex");
}

function nativeSelectionReceiptKey(row: AdmissionRow): string {
  return `local_native_admission_selection_v1:${row.run_event_id}`;
}

function nativeSelectionFingerprint(row: AdmissionRow, selection: HarnessAdmissionSelection): string {
  return createHash("sha256").update(createStableEventFingerprint({
    runEventId: row.run_event_id, attemptId: row.run_attempt_id, requestId: row.request_id,
    admissionFingerprint: row.fingerprint, selection,
  })).digest("hex");
}

function requestFingerprint({ run, turn, userMessage }: TurnAdmission): string {
  return createHash("sha256").update(createStableEventFingerprint({
    workspaceId: run.workspaceId, threadId: run.threadId, userId: run.userId,
    mode: run.mode, providerId: run.providerId, modelId: run.modelId,
    permissionProfileId: run.permissionProfileId, executionCapability: run.executionCapability ?? "repository",
    parentTurnId: turn.parentTurnId, parentItemId: userMessage.parentItemId, branchId: userMessage.branchId,
    content: userMessage.content,
  })).digest("hex");
}
function corrupt(message: string): LocalPersistenceError { return new LocalPersistenceError("corrupt", message); }
function isDelegated(admission: TurnAdmission): boolean {
  return admission.run.harnessSelection?.selection != null ||
    (admission.userMessage.type === "user_message" && admission.userMessage.content.harnessSelection !== undefined);
}

function restoreNativeSelection(admission: TurnAdmission, row: AdmissionRow, receipt: string): TurnAdmission {
  const { selection, fingerprint } = NativeSelectionReceiptSchema.parse(JSON.parse(receipt));
  if (admission.run.harnessSelection !== undefined || isDelegated(admission) ||
      fingerprint !== nativeSelectionFingerprint(row, selection)) {
    throw corrupt("Saved Native agent selection does not match the admission");
  }
  return { ...admission, run: { ...admission.run, harnessSelection: selection } };
}
