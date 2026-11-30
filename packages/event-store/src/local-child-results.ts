import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { LifecycleEventSchema, type EventId, type LifecycleEvent, type ToolCallId } from "@repo/platform-protocol";
import { z } from "zod";
import { EventStoreError, LocalPersistenceError } from "./errors.js";
import { createStableEventFingerprint } from "./fingerprint.js";
import type { LifecycleEventStore } from "./lifecycle-types.js";
import { LocalTurnArtifactScopeSchema, type LocalTurnArtifactScope } from "./local-turn-artifact-scope.js";
import type { LocalTurnAdmissions } from "./local-turn-admissions.js";
import type { LocalThreadInputRepository } from "./thread-inputs/LocalThreadInputRepository.js";
import { LOCAL_CHILD_RESULT_ARTIFACT_PREFIX, putChildResultArtifactWithin, readChildResultArtifact, validateChildResultArtifact } from "./local-child-result-artifact.js";
import {
  LocalChildResultArtifactSchema,
  LocalChildResultBindingSchema,
  LocalChildResultBindingRequestSchema,
  LocalChildResultRootEpochSchema,
  type LocalChildResultArtifact,
  type LocalChildResultBinding,
  type LocalChildResultInput,
} from "./local-child-result-types.js";

const BINDING_PREFIX = "local_child_result_binding_v1:";
const ROOT_PREFIX = "local_child_result_root_v1:";
const RootInputSchema = z.object({
  root: LocalTurnArtifactScopeSchema,
  rootEpoch: LocalChildResultRootEpochSchema,
}).strict();
const RootSealReasonSchema = z.enum(["stopped", "finalizing"]);
const RootRecordSchema = RootInputSchema.extend({ seal: RootSealReasonSchema.nullable() });
type RootInput = z.infer<typeof RootInputSchema>;
type Terminal = Extract<LifecycleEvent, { type: "turn.completed" | "turn.failed" | "turn.interrupted" }>;
type BindingInput = z.infer<typeof LocalChildResultBindingRequestSchema>;
type BindingReceipt = { status: "registered" | "existing"; binding: LocalChildResultBinding };
type StoredValue = { value: string };
// Reserved lineage name, used only by the private writer until Native registers the tool.
const SPAWN_TOOL = "subagent_spawn";

/** Private coordinator sink on LocalPersistence's exclusively owned connection. */
export class LocalChildResults {
  constructor(
    private readonly database: Database.Database,
    private readonly admissions: LocalTurnAdmissions,
    private readonly inputs: LocalThreadInputRepository,
    private readonly appendWithin: (event: LifecycleEvent, bindingId?: string) => LifecycleEvent,
    private readonly replay: LifecycleEventStore["replay"],
    private readonly guard: <T>(operation: () => T) => T,
  ) {}

  initialize(): void {
    this.guard(() => this.database.transaction(() => {
      for (const result of this.inputs.listAllChildResultsWithin()) {
        const binding = this.requireInput(result.binding.parent, result, "inventory");
        readChildResultArtifact(this.database, binding, result.artifact);
      }
    })());
  }

  async openRoot(value: RootInput): Promise<void> {
    const input = RootInputSchema.parse(value);
    this.write(() => {
      this.requireRunningRoot(input.root);
      const existing = this.readRoot(input.root.turnId);
      if (existing) {
        if (!same(existing, { ...input, seal: null })) throw conflict("Root epoch is already registered or sealed");
        return;
      }
      this.database.prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
        .run(ROOT_PREFIX + input.root.turnId, JSON.stringify({ ...input, seal: null }));
    });
  }

  async sealRoot(value: RootInput & { reason: z.infer<typeof RootSealReasonSchema> }): Promise<void> {
    const { reason, ...input } = RootInputSchema.extend({ reason: RootSealReasonSchema }).parse(value);
    this.write(() => {
      const saved = this.requireRoot(input);
      if (saved.seal === reason) return;
      if (saved.seal === "stopped") throw conflict("A stopped root admission cannot be reopened");
      this.requireRunningRoot(input.root);
      this.database.prepare("UPDATE metadata SET value=? WHERE key=?")
        .run(JSON.stringify({ ...saved, seal: reason }), ROOT_PREFIX + input.root.turnId);
      if (reason === "stopped") this.inputs.disposeChildResultsWithin(input.root, "root_stopped");
    });
  }

  async bind(input: BindingInput): Promise<BindingReceipt> {
    const requested = LocalChildResultBindingRequestSchema.parse(input);
    return this.write(() => {
      const { root, parent, child, parentToolCallId } = requested;
      const parentAdmission = this.requireAdmission(parent);
      const childAdmission = this.requireAdmission(child);
      if (!same(root, parent) || parent.threadId === child.threadId ||
          parent.userId !== child.userId || parent.workspaceId !== child.workspaceId ||
          parentAdmission.run.providerId !== childAdmission.run.providerId ||
          parentAdmission.run.modelId !== childAdmission.run.modelId)
        throw conflict("Attached child differs from its exact root scope");
      const key = bindingKey(child.turnId);
      const rootRecord = this.requireRoot(requested);
      this.requireCredential(requested);
      const spawn = this.requireSpawnCall(parent, parentToolCallId);
      const candidate = { ...requested, bindingId: randomUUID(), parentToolStartedEventId: spawn.eventId };
      const existing = this.readBinding(key);
      if (existing) {
        if (!same(existing, { ...candidate, bindingId: existing.bindingId }))
          throw conflict("Child already has a different delegation binding");
        return { status: "existing", binding: existing };
      }
      this.requireRunningRoot(parent);
      if (rootRecord.seal !== null || this.latest(child) !== null || spawn.settled)
        throw conflict("Attaching a child requires an active root, open spawn call and unstarted child");
      const siblings = this.database.prepare(`
        SELECT value FROM metadata WHERE substr(key,1,?)=? AND
        (json_extract(CASE WHEN json_valid(value) THEN value END,'$.delegationId')=?
          OR json_extract(CASE WHEN json_valid(value) THEN value END,'$.parent.turnId')=?)`)
        .iterate(BINDING_PREFIX.length, BINDING_PREFIX, candidate.delegationId, parent.turnId) as Iterable<StoredValue>;
      for (const row of siblings) {
        const sibling = LocalChildResultBindingSchema.parse(JSON.parse(row.value));
        if (sibling.delegationId === candidate.delegationId ||
            (same(sibling.parent, parent) && sibling.parentToolCallId === candidate.parentToolCallId) ||
            !same(sibling.root, root) || sibling.rootEpoch !== candidate.rootEpoch)
          throw conflict("Delegation, spawn call or root epoch conflicts with existing binding");
      }
      this.database.prepare("INSERT INTO metadata(key,value) VALUES (?,?)").run(key, JSON.stringify(candidate));
      return { status: "registered", binding: candidate };
    });
  }

  forBinding(binding: LocalChildResultBinding): LifecycleEventStore {
    const appendBatch: LifecycleEventStore["appendBatch"] = async (values) => {
      const events = values.map((value) => LifecycleEventSchema.parse(value));
      const terminal = events.at(-1);
      if (isTerminal(terminal)) {
        const output = this.guard(() => {
          this.requireBinding(binding);
          return terminal.type === "turn.completed" ? this.readCompletedOutput(binding.child, terminal) : "";
        });
        const artifact = await this.putResult({ binding, terminalEventId: terminal.eventId, output });
        return this.appendTerminal({ binding, artifact, events });
      }
      return this.write(() => {
        this.requireBinding(binding);
        this.assertEvents(binding.child, events);
        return events.map((event) => this.appendWithin(event));
      });
    };
    return {
      appendBatch,
      append: async (event) => (await appendBatch([event]))[0]!,
      replay: async (query) => {
        this.guard(() => {
          this.requireBinding(binding);
          if (query.turnId !== binding.child.turnId) throw conflict("Child replay escaped its bound attempt");
        });
        return this.replay(query);
      },
    };
  }

  async putResult(input: { binding: LocalChildResultBinding; terminalEventId: EventId; output: string }) {
    return this.write(() => {
      const binding = this.requireBinding(input.binding);
      return putChildResultArtifactWithin(this.database, binding, input.terminalEventId, input.output);
    });
  }

  async appendTerminal(input: {
    binding: LocalChildResultBinding;
    artifact: LocalChildResultArtifact;
    events: readonly LifecycleEvent[];
  }): Promise<readonly LifecycleEvent[]> {
    return this.write(() => {
      const binding = this.requireBinding(input.binding);
      const artifact = LocalChildResultArtifactSchema.parse(input.artifact);
      const events = input.events.map((event) => LifecycleEventSchema.parse(event));
      const attempt = events[0];
      const terminal = events[1];
      this.assertEvents(binding.child, events);
      if (events.length !== 2 || !attempt || !isTerminal(terminal) || artifact.terminalEventId !== terminal.eventId ||
          attempt.sequence + 1 !== terminal.sequence ||
          attempt.type !== (terminal.type === "turn.completed" ? "run_attempt.succeeded" : terminal.type.replace("turn.", "run_attempt.")))
        throw conflict("Child result requires its canonical attempt and turn terminal batch");
      const output = readChildResultArtifact(this.database, binding, artifact);
      if (output !== (terminal.type === "turn.completed" ? this.readCompletedOutput(binding.child, terminal) : ""))
        throw conflict("Child result differs from the canonical final answer");
      const appended = events.map((event) => this.appendWithin(event, binding.bindingId));
      const status = terminal.payload.outcome.status;
      const parentTerminal = this.latest(binding.parent);
      const root = this.requireRoot(binding);
      const spawn = this.requireBindingSpawnCall(binding);
      const disposition = root.seal === "stopped" ? "root_stopped"
        : isTerminal(parentTerminal) ? "parent_terminal"
        : spawn.failed ? "spawn_unavailable" : null;
      this.inputs.admitChildResultWithin({ kind: "child_result", binding, artifact, status }, disposition);
      return appended;
    });
  }

  async listPending(parent: LocalTurnArtifactScope, afterOrder: number | null, limit: number) {
    const scope = LocalTurnArtifactScopeSchema.parse(parent);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
        (afterOrder !== null && (!Number.isSafeInteger(afterOrder) || afterOrder < 0)))
      throw new EventStoreError("invalid_replay_limit", "Child result input page is outside its bounds");
    return this.guard(() => this.database.transaction(() => {
      this.requireAdmission(scope);
      const results = this.inputs.listChildResultsWithin(scope, afterOrder ?? 0, limit);
      for (const result of results) this.requireInput(scope, result);
      return { results, nextOrder: results.at(-1)?.order ?? null };
    })());
  }

  async readPending(parent: LocalTurnArtifactScope, input: LocalChildResultInput): Promise<string> {
    return this.guard(() => this.database.transaction(() => {
      this.requireAdmission(LocalTurnArtifactScopeSchema.parse(parent));
      const saved = this.inputs.listChildResultsWithin(parent, input.order - 1, 1)[0];
      if (!saved || !same(saved, input)) throw conflict("Parent input does not contain this child result");
      const binding = this.requireInput(parent, saved);
      return readChildResultArtifact(this.database, binding, saved.artifact);
    })());
  }

  /** Recovery inventory. Absence of an inbox reference does not authorize reclamation. */
  async listArtifactDebt(value: RootInput, afterArtifactId: string | null, limit: number) {
    const input = RootInputSchema.parse(value);
    const scope = input.root;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
        (afterArtifactId !== null && !/^art_[a-f0-9]{64}$/u.test(afterArtifactId)))
      throw new EventStoreError("invalid_replay_limit", "Child result artifact debt page is outside its bounds");
    return this.guard(() => this.database.transaction(() => {
      this.requireAdmission(scope);
      this.requireRoot(input);
      const rows = this.database.prepare(`
        SELECT key,value FROM metadata artifacts WHERE artifacts.key>? AND substr(artifacts.key,1,?)=?
          AND json_extract(CASE WHEN json_valid(artifacts.value) THEN artifacts.value END,'$.binding.root.turnId')=?
          AND json_extract(CASE WHEN json_valid(artifacts.value) THEN artifacts.value END,'$.binding.root.runAttemptId')=?
          AND json_extract(CASE WHEN json_valid(artifacts.value) THEN artifacts.value END,'$.binding.rootEpoch')=?
          AND NOT EXISTS (SELECT 1 FROM local_thread_inputs inputs
            WHERE inputs.item_id=json_extract(CASE WHEN json_valid(artifacts.value) THEN artifacts.value END,'$.artifact.artifactId')
              AND inputs.delivery='child_result')
        ORDER BY artifacts.key LIMIT ?`)
        .all(LOCAL_CHILD_RESULT_ARTIFACT_PREFIX + (afterArtifactId?.slice(4) ?? ""), LOCAL_CHILD_RESULT_ARTIFACT_PREFIX.length,
          LOCAL_CHILD_RESULT_ARTIFACT_PREFIX, scope.turnId, scope.runAttemptId, input.rootEpoch, limit) as { key: string; value: string }[];
      const artifacts = rows.map((row) => {
        const record = validateChildResultArtifact(row.key, row.value);
        if (!same(record.binding.root, scope)) throw conflict("Artifact debt escaped its exact root");
        this.requireBinding(record.binding, "inventory");
        return { binding: record.binding, artifact: record.artifact };
      });
      return { artifacts, nextArtifactId: artifacts.at(-1)?.artifact.artifactId ?? null };
    })());
  }

  assertTerminalOwnerWithin(event: LifecycleEvent, bindingId?: string): void {
    if (!isTerminal(event) && !isAttemptTerminal(event)) return;
    const binding = this.readBinding(bindingKey(event.turnId));
    if (binding && binding.bindingId !== bindingId)
      throw conflict("Bound child terminal requires same-writer result settlement");
  }

  private requireInput(parent: LocalTurnArtifactScope, input: LocalChildResultInput, mode: "active" | "inventory" = "active") {
    const binding = this.requireBinding(input.binding, mode);
    const terminal = this.latest(binding.child);
    if (!same(parent, binding.parent) || !isTerminal(terminal) ||
        terminal.eventId !== input.artifact.terminalEventId || terminal.payload.outcome.status !== input.status)
      throw conflict("Parent input has no exact terminal source");
    return binding;
  }

  private requireBinding(value: LocalChildResultBinding, mode: "active" | "inventory" = "active") {
    const binding = LocalChildResultBindingSchema.parse(value);
    const stored = this.readBinding(bindingKey(binding.child.turnId));
    if (!stored || !same(stored, binding)) throw conflict("Child result binding is missing or changed");
    this.requireAdmission(stored.parent);
    this.requireAdmission(stored.child);
    this.requireRoot({ root: stored.root, rootEpoch: stored.rootEpoch });
    if (mode === "active" || stored.parentToolCallId !== undefined) {
      this.requireCredential(stored);
      this.requireBindingSpawnCall(stored);
    }
    return stored;
  }

  private requireCredential({ parent, child }: Pick<LocalChildResultBinding, "parent" | "child">) {
    const credential = this.admissions.readCredentialAcquisition(parent);
    if (!credential || !this.admissions.matchesCredentialAcquisition(child, credential))
      throw conflict("Child admission does not share the root credential capture");
  }

  private requireBindingSpawnCall(binding: LocalChildResultBinding) {
    if (!binding.parentToolCallId || !binding.parentToolStartedEventId)
      throw conflict("Child binding predates canonical spawn lineage");
    const spawn = this.requireSpawnCall(binding.parent, binding.parentToolCallId);
    if (spawn.eventId !== binding.parentToolStartedEventId)
      throw conflict("Child binding spawn start event has changed");
    return spawn;
  }

  private requireSpawnCall(parent: LocalTurnArtifactScope, parentToolCallId: ToolCallId) {
    const rows = this.database.prepare(`SELECT event_json FROM events WHERE family='lifecycle' AND stream_type='turn'
      AND stream_id=? AND json_extract(event_json,'$.toolCallId')=?
      AND json_extract(event_json,'$.type') IN ('tool_call.started','tool_call.completed','tool_call.failed',
        'tool_call.declined','tool_call.interrupted') ORDER BY sequence LIMIT 3`)
      .all(parent.turnId, parentToolCallId) as { event_json: string }[];
    const events = rows.map(({ event_json }) => LifecycleEventSchema.parse(JSON.parse(event_json)));
    this.assertEvents(parent, events);
    const [started, settled] = events;
    if (events.some((event) => event.producer.kind !== "runtime_kernel") ||
        started?.type !== "tool_call.started" || started.payload.toolName !== SPAWN_TOOL || events.length > 2 ||
        (settled && (!isSpawnSettlement(settled) || settled.itemId !== started.itemId ||
          (settled.payload.toolName !== undefined && settled.payload.toolName !== SPAWN_TOOL) ||
          (settled.payload.callBatchId !== undefined && settled.payload.callBatchId !== started.payload.callBatchId))))
      throw conflict("Child binding has no exact canonical parent spawn call");
    return { eventId: started.eventId, settled: settled !== undefined, failed: settled !== undefined && settled.type !== "tool_call.completed" };
  }

  private readRoot(turnId: LocalTurnArtifactScope["turnId"]) {
    const row = this.database.prepare("SELECT value FROM metadata WHERE key=?").get(ROOT_PREFIX + turnId) as StoredValue | undefined;
    if (!row) return null;
    const record = RootRecordSchema.parse(JSON.parse(row.value));
    if (record.root.turnId !== turnId) throw conflict("Stored root epoch is in the wrong scope");
    return record;
  }

  private requireRoot(input: RootInput) {
    const record = this.readRoot(input.root.turnId);
    if (!record || !same(record.root, input.root) || record.rootEpoch !== input.rootEpoch)
      throw conflict("Child result root epoch is not registered");
    return record;
  }

  private requireRunningRoot(scope: LocalTurnArtifactScope) {
    this.requireAdmission(scope);
    const last = this.latest(scope);
    if (this.readBinding(bindingKey(scope.turnId)) || isTerminal(last) || isAttemptTerminal(last))
      throw conflict("A registered child or terminal turn cannot become an active root");
    const row = this.database.prepare(`SELECT event_json FROM events WHERE family='lifecycle' AND stream_type='turn'
      AND stream_id=? AND json_extract(event_json,'$.type')='run_attempt.started' ORDER BY sequence DESC LIMIT 1`)
      .get(scope.turnId) as { event_json: string } | undefined;
    if (!row) throw conflict("Root admission has no canonical running attempt");
    this.assertEvents(scope, [LifecycleEventSchema.parse(JSON.parse(row.event_json))]);
  }

  private readBinding(key: string) {
    const row = this.database.prepare("SELECT value FROM metadata WHERE key=?").get(key) as StoredValue | undefined;
    if (!row) return null;
    const binding = LocalChildResultBindingSchema.parse(JSON.parse(row.value));
    if (key !== bindingKey(binding.child.turnId)) throw conflict("Stored child binding is in the wrong scope");
    return binding;
  }

  private requireAdmission(scope: LocalTurnArtifactScope) {
    const admission = this.admissions.getByTurn(scope.turnId);
    if (!admission || admission.run.id !== scope.runId || admission.run.threadId !== scope.threadId ||
        admission.run.userId !== scope.userId || admission.run.workspaceId !== scope.workspaceId ||
        admission.runAttemptId !== scope.runAttemptId || admission.run.harnessSelection !== undefined ||
        admission.userMessage.type !== "user_message" || admission.userMessage.content.harnessSelection !== undefined)
      throw conflict("Child result scope differs from the canonical Native admission");
    return admission;
  }

  private assertEvents(scope: LocalTurnArtifactScope, events: readonly LifecycleEvent[]) {
    const workerId = this.requireAdmission(scope).run.workerId;
    if (events.some((event) => event.turnId !== scope.turnId || event.threadId !== scope.threadId ||
        event.runAttemptId !== scope.runAttemptId || event.producer.id !== workerId))
      throw conflict("Child lifecycle escaped its bound attempt or worker");
  }

  private latest(scope: LocalTurnArtifactScope) {
    const row = this.database.prepare(`SELECT event_json FROM events WHERE family='lifecycle' AND stream_type='turn'
      AND stream_id=? ORDER BY sequence DESC LIMIT 1`).get(scope.turnId) as { event_json: string } | undefined;
    if (!row) return null;
    const event = LifecycleEventSchema.parse(JSON.parse(row.event_json));
    this.assertEvents(scope, [event]);
    return event;
  }

  private readCompletedOutput(child: LocalTurnArtifactScope, terminal: Terminal): string {
    const row = this.database.prepare(`SELECT completed.event_json FROM events completed
      WHERE completed.family='lifecycle' AND completed.stream_type='turn' AND completed.stream_id=?
      AND completed.sequence=? AND json_extract(completed.event_json,'$.type')='item.completed'
      AND EXISTS (SELECT 1 FROM events delta WHERE delta.family='lifecycle' AND delta.stream_type='turn'
        AND delta.stream_id=completed.stream_id AND delta.sequence=completed.sequence-1
        AND json_extract(delta.event_json,'$.type')='assistant_message.delta'
        AND json_extract(delta.event_json,'$.payload.phase')='final_answer'
        AND json_extract(delta.event_json,'$.itemId')=json_extract(completed.event_json,'$.itemId'))
      LIMIT 1`).get(child.turnId, terminal.sequence - 2) as { event_json: string } | undefined;
    const event = row ? LifecycleEventSchema.parse(JSON.parse(row.event_json)) : null;
    if (event?.type !== "item.completed" || typeof event.payload.result.output !== "string")
      throw new LocalPersistenceError("corrupt", "Completed child lacks canonical final answer bytes");
    this.assertEvents(child, [event]);
    return event.payload.result.output;
  }

  private write<T>(operation: () => T): T {
    return this.guard(() => this.database.transaction(operation).immediate());
  }
}

function bindingKey(turnId: LocalTurnArtifactScope["turnId"]): string {
  return BINDING_PREFIX + turnId;
}

function isSpawnSettlement(event: LifecycleEvent) {
  return event.type === "tool_call.completed" || event.type === "tool_call.failed" ||
    event.type === "tool_call.declined" || event.type === "tool_call.interrupted";
}
function isTerminal(event: LifecycleEvent | null | undefined): event is Terminal {
  return event?.type === "turn.completed" || event?.type === "turn.failed" || event?.type === "turn.interrupted";
}
function isAttemptTerminal(event: LifecycleEvent | null): boolean {
  return event?.type === "run_attempt.succeeded" || event?.type === "run_attempt.failed" || event?.type === "run_attempt.interrupted";
}
function same(a: unknown, b: unknown): boolean {
  return createStableEventFingerprint(a) === createStableEventFingerprint(b);
}
function conflict(message: string) {
  return new EventStoreError("idempotency_conflict", message);
}
