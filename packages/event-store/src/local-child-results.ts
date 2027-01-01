import { LocalWorkerInbox } from "./local-worker-inbox.js";
import { transitionWorkerDelivery, type WorkerDeliveryStore } from "./worker-delivery.js";
import { readLocalOwnedThread } from "./local-thread-ownership.js";
import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import {
  MAX_NESTED_WORKERS, observedDelegationIdentityInput, type ObservedDelegation,
  ModelIdSchema, ReasoningEffortSchema, ProtocolTimestampSchema,
  LocalTurnConfigurationSchema, PlatformEventSchema, LifecycleEventSchema, ToolCallIdSchema, toPublicProtocolError, type EventId, type LifecycleEvent, type ToolCallId,
} from "@repo/platform-protocol";
import { z } from "zod";
import { EventStoreError, LocalPersistenceError } from "./errors.js";
import { createStableEventFingerprint } from "./fingerprint.js";
import { isTerminalEvidence, LocalChildGraph, LocalChildGraphPageSchema, LocalChildGraphRequestPageSchema } from "./local-child-graph.js";
import type { LifecycleEventStore } from "./lifecycle-types.js";
import { LocalTurnArtifactScopeSchema, type LocalTurnArtifactScope } from "./local-turn-artifact-scope.js";
import type { LocalTurnAdmissions } from "./local-turn-admissions.js";
import type { LocalThreadInputRepository } from "./thread-inputs/LocalThreadInputRepository.js";
import { LOCAL_CHILD_RESULT_ARTIFACT_PREFIX, putChildResultArtifactWithin, readChildResultArtifact, validateChildResultArtifact } from "./local-child-result-artifact.js";
import {
  activeChildProviderRequest, assertChildProviderManifest, ChildProviderLookupSchema, ChildProviderPrepareSchema, ChildProviderRequestIdSchema,
  ChildProviderScopeSchema, ChildProviderSettleSchema, ChildProviderTokenSchema, childProviderReceiptKey,
  createResponseEvidence, MAX_CHILD_PROVIDER_INPUTS, MAX_CHILD_PROVIDER_INPUT_BYTES, MAX_CHILD_PROVIDER_MANIFEST_BYTES,
  readChildProviderReceipt,
  readChildProviderReceiptByKey, writeChildProviderReceipt, type ChildProviderReceipt, type HistoricalChildProviderProof,
} from "./local-child-provider-receipt.js";
import {
  completeChildWaitReceipt, findChildWaitCall, insertChildWaitPin, LOCAL_CHILD_WAIT_TOOL,
  readChildWaitReceipt, releaseChildWaitReceipt, type LocalChildWaitReceipt,
} from "./local-child-wait-receipt.js";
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
const SPAWN_TOOL = "subagent_spawn";
const MAX_WAIT_MS = 30_000;
const MAX_WAITERS = 64;

/** Private coordinator sink on LocalPersistence's exclusively owned connection. */
export class LocalChildResults {
  private readonly inbox: LocalWorkerInbox;
  private readonly graph: LocalChildGraph;
  private readonly wakes = new Map<string, Set<() => void>>();
  private waiterCount = 0;
  private closed = false;
  constructor(
    private readonly database: Database.Database,
    private readonly admissions: LocalTurnAdmissions,
    private readonly inputs: LocalThreadInputRepository,
    private readonly appendWithin: (event: LifecycleEvent, bindingId?: string) => LifecycleEvent,
    private readonly replay: LifecycleEventStore["replay"],
    private readonly guard: <T>(operation: () => T) => T,
  ) {
    this.inbox = new LocalWorkerInbox(database);
    this.graph = new LocalChildGraph(database);
  }

  initialize(): void {
    this.guard(() => this.database.transaction(() => {
      this.graph.initialize();
      this.inbox.initialize();
      for (const result of this.inputs.listAllChildResultsWithin()) {
        const binding = this.requireInput(result.binding.parent, result, "inventory");
        readChildResultArtifact(this.database, binding, result.artifact);
      }
    })());
  }

  workerInbox(value: LocalChildResultBinding) {
    const target = LocalChildResultBindingSchema.parse(value);
    const active = <T>(operation: () => T) => this.write(() => {
      const binding = this.requireBinding(target);
      if (!binding.worker || !same(binding.root, binding.parent) || this.requireRoot(binding).seal ||
          isTerminal(this.latest(binding.child))) throw conflict("Inactive worker inbox");
      this.requireRunningRoot(binding.root);
      return operation();
    });
    return {
      enqueue: (message: Parameters<LocalWorkerInbox["enqueue"]>[1], sibling?: LocalChildResultBinding) => active(() => {
        let source = target.root.turnId;
        if (sibling) {
          const from = this.requireBinding(sibling);
          if (message.kind !== "peer" || from.worker?.id !== message.sender ||
              from.worker.id === target.worker?.id || !same(from.root, target.root) ||
              from.rootEpoch !== target.rootEpoch || isTerminal(this.latest(from.child)))
            throw conflict("Invalid worker sender");
          source = from.child.turnId;
        }
        if (!sibling && message.kind !== "parent") {
          const { root, rootEpoch } = target;
          const { entries, launches } = this.readNestedRoster({ root, rootEpoch }, target);
          const launch = launches.get(message.sender);
          const sender = entries.find(entry => entry.delegationId === message.sender);
          if (!launch?.turn || !sender || (sender.status !== "working" &&
              !(message.kind === "report" && sender.status === "completed")))
            throw conflict("Invalid nested inbox sender");
          const indirect = sender.parentDelegationId !== target.worker?.id;
          if (indirect && message.kind !== "report") throw conflict("Invalid nested peer");
          if (message.kind === "report" && message.id !== launch.call)
            throw conflict("Invalid nested report call");
          const senderKey = JSON.stringify([target.bindingId, message.sender, message.kind]);
          return this.inbox.enqueue(target, message, senderKey, indirect);
        }
        return this.inbox.enqueue(target, message, source);
      }),
      snapshot: () => active(() => {
        const entries = this.inbox.pending(target);
        let claim: string | undefined;
        return {
          entries: entries.map(({ kind, text, id }) => ({ kind, text, id })),
          dispatch: () => {
            if (claim || !entries.length) throw conflict("Invalid worker dispatch");
            claim = active(() => this.inbox.dispatch(target, entries));
          },
          accept: () => active(() => {
            if (!claim) throw conflict("Missing worker dispatch");
            this.inbox.accept(target, claim, entries.length);
          }),
        };
      }),
      cancel: () => this.write(() => {
        this.requireBinding(target);
        this.inbox.cancel(target.child.turnId);
      }),
    };
  }

  readonly workerDelivery: WorkerDeliveryStore = async (value, command) => this.write(() => {
    const root = LocalTurnArtifactScopeSchema.parse(value);
    const registered = this.readRoot(root.turnId);
    if (!registered && command.type === "claim" && !command.recipient) return [];
    const scope = { root, rootEpoch: root.runAttemptId };
    if (this.requireRoot(scope).seal === "stopped") throw conflict("Stopped worker parent");
    this.requireRunningRoot(root);
    if (command.type === "closeInbox" || (command.type === "claim" && command.recipient)) {
      throw conflict("Missing nested worker registration");
    } else if (command.type === "enqueue") {
      const binding = this.readBinding(BINDING_PREFIX + command.message.childTurnId);
      if (command.message.kind !== "progress" || !binding || !same(binding.root, root) ||
          binding.rootEpoch !== root.runAttemptId || binding.worker?.id !== command.message.workerId ||
          isTerminal(this.latest(binding.child))) throw conflict("Invalid worker progress binding");
    }
    return this.updateDelivery(root.turnId, command);
  });

  // Only the local workspace holds the admitted owner and its live registration.
  // A stopped owner may still close its inbox while the root continues.
  readonly workerDeliveryForNested = async (
    nested: { owner: LocalChildResultBinding; workerId: LocalChildResultBinding["delegationId"]; childTurnId: string },
    command: Parameters<WorkerDeliveryStore>[1],
  ) => this.write(() => {
    const owner = this.requireBinding(nested.owner);
    const { root, rootEpoch } = owner;
    const { seal } = this.requireRoot({ root, rootEpoch });
    if (seal === "stopped" && command.type === "closeInbox") return [];
    this.requireRunningRoot(root);
    if (!owner.worker || !same(owner.parent, root) ||
        owner.rootEpoch !== root.runAttemptId || nested.workerId === owner.worker.id ||
        nested.childTurnId !== nested.workerId + "_1" ||
        (command.type !== "closeInbox" && (seal || isTerminal(this.latest(owner.child)))))
      throw conflict("Inactive nested worker owner");
    const target = command.type === "enqueue" ? command.message :
      command.type === "claim" || command.type === "closeInbox" ? command.recipient : undefined;
    if (command.type === "retain" || (command.type === "enqueue" && command.message.kind !== "inbox") ||
        (command.type === "claim" && !target) || (target && (target.workerId !== nested.workerId ||
        target.childTurnId !== nested.childTurnId))) throw conflict("Invalid nested worker recipient");
    return this.updateDelivery(root.turnId, command, false, nested);
  });

  private updateDelivery(turnId: LocalTurnArtifactScope["turnId"], command: Parameters<WorkerDeliveryStore>[1] | null,
    completing = false, nested?: { workerId: string; childTurnId: string }) {
    const key = "private_worker_delivery_v1:" + turnId;
    const row = this.database.prepare("SELECT value FROM metadata WHERE key=?").get(key) as StoredValue | undefined;
    const { entries, messages, canComplete } = transitionWorkerDelivery(row ? JSON.parse(row.value) : [], command);
    // Claim-only commands must stay within the registered recipient, even
    // when several siblings and the root share the same journal.
    if (command && "claim" in command && entries.some(entry => entry.claim === command.claim &&
        (nested ? entry.kind !== "inbox" || entry.workerId !== nested.workerId ||
          entry.childTurnId !== nested.childTurnId : entry.kind === "inbox")))
      throw conflict("Worker claim belongs to another recipient");
    if (completing && !canComplete)
      throw conflict("Parent cannot complete with unconfirmed worker deliveries");
    if (entries.length) this.database.prepare("INSERT OR REPLACE INTO metadata(key,value) VALUES (?,?)")
      .run(key, JSON.stringify(entries));
    return messages;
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
      this.graph.open(input.root, input.rootEpoch, this.requireAdmission(input.root).run.workerId, this.latest(input.root));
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
      this.inbox.cancel(input.root.turnId);
      this.graph.advance(input.root.turnId);
      if (reason === "stopped") {
        this.updateDelivery(input.root.turnId, null);
        this.abandonPreparedProviderRequest(input, "root_stopped");
        this.inputs.disposeChildResultsWithin(input.root, "root_stopped");
      }
    });
    if (reason === "stopped") this.wakeTurn(input.root.turnId);
  }

  /** A tool call can publish one thread and one binding. Replays can inspect
   * the original handle but must never start a second provider operation. */
  admitChild(scope: RootInput, parentToolCallId: ToolCallId, delegationId: LocalChildResultBinding["delegationId"],
    thread: Parameters<LocalTurnAdmissions["createChildWithin"]>[0],
    candidate: Parameters<LocalTurnAdmissions["createChildWithin"]>[1],
    worker?: LocalChildResultBinding["worker"]): BindingReceipt {
    const { root, rootEpoch } = RootInputSchema.parse(scope);
    return this.write(() => {
      this.requireRoot(scope);
      this.requireSpawnCall(root, parentToolCallId);
      const row = this.database.prepare(`SELECT value FROM metadata WHERE substr(key,1,?)=?
        AND json_extract(CASE WHEN json_valid(value) THEN value END,'$.parent.turnId')=?
        AND json_extract(CASE WHEN json_valid(value) THEN value END,'$.parentToolCallId')=?`)
        .get(BINDING_PREFIX.length, BINDING_PREFIX, root.turnId, parentToolCallId) as StoredValue | undefined;
      if (row) {
        const binding = this.requireBinding(LocalChildResultBindingSchema.parse(JSON.parse(row.value)));
        if (!same(binding.parent, root) || binding.rootEpoch !== rootEpoch) throw conflict("Spawn belongs to another attempt");
        return { status: "existing", binding };
      }
      const { admission, newlyAdmitted } = this.admissions.createChildWithin(thread, candidate, root);
      if (!newlyAdmitted) throw conflict("Child admission already exists without this binding");
      const child = { userId: admission.run.userId, workspaceId: admission.run.workspaceId, threadId: admission.run.threadId,
        runId: admission.run.id, turnId: admission.turn.id, runAttemptId: admission.runAttemptId };
      return this.bindWithin({ root, rootEpoch, parent: root, child, parentToolCallId, delegationId,
        ...(worker ? { worker } : {}) });
    });
  }

  /** Exclusive startup only. A lost supervisor cannot accept further work,
   * even when another runtime owns the underlying turn's settlement. */
  evictLostSupervisor(turnId: LocalTurnArtifactScope["turnId"]): void {
    this.guard(() => {
      const root = this.readRoot(turnId);
      const binding = root ? null : this.readBinding(bindingKey(turnId));
      const scope = root?.root ?? binding?.child;
      if (!scope) return;
      this.write(() => {
        const owner = root ?? (binding && this.requireRoot(binding));
        if (!owner) return;
        const evicted = this.graph.evict(owner.root, scope, this.requireGraphWorkerId(scope));
        if (!root || (!evicted && !this.graph.isEvicted(turnId))) return;

        const stopped = root.seal === "stopped";
        const abandoned = this.abandonPreparedProviderRequest(
          { root: root.root, rootEpoch: root.rootEpoch }, stopped ? "root_stopped" : "parent_terminal",
        );
        // A previous eviction may have cancelled pending results but left prepared claims.
        if (abandoned && !evicted) this.graph.advance(turnId);
        if (evicted) this.inputs.disposeChildResultsWithin(scope, stopped ? "root_stopped" : "spawn_unavailable");
      });
    });
  }

  lifecycleForRecovery(turnId: LocalTurnArtifactScope["turnId"]): LifecycleEventStore | null {
    const binding = this.guard(() => this.readBinding(bindingKey(turnId)));
    return binding ? this.boundLifecycle(binding, true) : null;
  }

  async bind(input: BindingInput): Promise<BindingReceipt> {
    const requested = LocalChildResultBindingRequestSchema.parse(input);
    return this.write(() => this.bindWithin(requested));
  }

  /** Internal seam for the existing LocalPersistence writer transaction. */
  bindWithin(input: BindingInput): BindingReceipt {
    if (!this.database.inTransaction)
      throw new LocalPersistenceError("unavailable", "Atomic child binding requires the existing SQLite writer transaction");
    const requested = LocalChildResultBindingRequestSchema.parse(input);
    const { root, parent, child, parentToolCallId } = requested;
    const parentAdmission = this.requireAdmission(parent);
    const childAdmission = this.requireAdmission(child);
    const configuration = LocalTurnConfigurationSchema.safeParse(
      childAdmission.userMessage.type === "user_message" ? childAdmission.userMessage.content.configuration ?? {} : {},
    );
    if (!configuration.success || configuration.data.proactiveDelegation === true ||
        configuration.data.shareParentHistory === true)
      throw conflict("A child cannot inherit proactive delegation or parent history consent");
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
    const generations = new Set<number>();
    for (const row of siblings) {
      const sibling = LocalChildResultBindingSchema.parse(JSON.parse(row.value));
      if (candidate.worker && sibling.worker?.id === candidate.worker.id) {
        const { generation, role, id } = sibling.worker;
        if (candidate.worker.role !== role || generation >= candidate.worker.generation || generations.has(generation) ||
            (generation === 1) !== (id === sibling.delegationId))
          throw conflict("Worker continuation conflicts with its original identity");
        generations.add(generation);
        this.requireCompletedGeneration(sibling, child);
      }
      if (sibling.delegationId === candidate.delegationId ||
          (same(sibling.parent, parent) && sibling.parentToolCallId === candidate.parentToolCallId) ||
          !same(sibling.root, root) || sibling.rootEpoch !== candidate.rootEpoch)
        throw conflict("Delegation, spawn call or root epoch conflicts with existing binding");
    }
    if (candidate.worker && (candidate.worker.generation !== generations.size + 1 ||
        (!generations.size && candidate.worker.id !== candidate.delegationId)))
      throw conflict("Worker generation does not follow its original task");
    this.database.prepare("INSERT INTO metadata(key,value) VALUES (?,?)").run(key, JSON.stringify(candidate));
    this.graph.attach(root.turnId, child, childAdmission.run.workerId);
    return { status: "registered", binding: candidate };
  }

  private requireCompletedGeneration(previous: LocalChildResultBinding, next: LocalTurnArtifactScope) {
    const id = this.graph.completedResultId(previous.root, previous.child);
    const result = id && this.inputs.readChildResultStateWithin(id);
    if (!result || result.state !== "consumed" || result.input.status !== "completed" ||
        !same(result.input.binding, previous))
      throw conflict("Worker continuation requires an acknowledged successful result");
    this.readProviderInput(previous, result.input, true);
    const prior = this.requireAdmission(previous.child).run;
    const current = this.requireAdmission(next).run;
    if (prior.workerId !== current.workerId || prior.permissionProfileId !== current.permissionProfileId ||
        readLocalOwnedThread(this.database, previous.child).title !== readLocalOwnedThread(this.database, next).title)
      throw conflict("Worker continuation changed its admitted scope");
  }

  forBinding(binding: LocalChildResultBinding): LifecycleEventStore {
    return this.boundLifecycle(binding, false);
  }

  private boundLifecycle(binding: LocalChildResultBinding, recovering: boolean): LifecycleEventStore {
    const appendBatch: LifecycleEventStore["appendBatch"] = async (values) => {
      const events = values.map((value) => LifecycleEventSchema.parse(value));
      const terminal = events.at(-1);
      if (recovering && terminal?.type !== "turn.failed" && terminal?.type !== "turn.interrupted")
        throw conflict("Lost children require an atomic runtime failure or interruption");
      if (isTerminal(terminal)) {
        // Process-loss recovery also closes any open tools and items. Preserve
        // those events and the terminal pair in the same writer transaction.
        if (terminal.type !== "turn.completed") {
          const recovered = this.write(() => {
            const saved = this.requireBinding(binding);
            this.assertEvents(saved.child, events);
            const prefix = events.slice(0, -2);
            if (prefix.some((event) => isTerminal(event) || isAttemptTerminal(event)))
              throw conflict("Child recovery cannot contain a second terminal");
            const pair = events.slice(-2);
            this.requireTerminalBatch(saved, pair);
            const appended = prefix.map((event) => this.appendWithin(event, saved.bindingId));
            const artifact = putChildResultArtifactWithin(this.database, saved, terminal.eventId, "");
            const result = this.appendTerminalWithin({ binding: saved, artifact, events: pair }, recovering);
            return { ...result, appended: [...appended, ...result.appended] };
          });
          if (recovered.notify) this.wakeTurn(binding.parent.turnId);
          return recovered.appended;
        }
        const output = this.guard(() => {
          const saved = this.requireBinding(binding);
          const validated = this.requireTerminalBatch(saved, events);
          return validated.type === "turn.completed" ? this.readCompletedOutput(saved.child, validated) : "";
        });
        const artifact = await this.putResult({ binding, terminalEventId: terminal.eventId, output });
        return this.appendTerminal({ binding, artifact, events });
      }
      return this.write(() => {
        const saved = this.requireBinding(binding);
        this.assertEvents(saved.child, events);
        if (events.some((event) => isTerminal(event) || isAttemptTerminal(event)))
          throw conflict("Bound child terminal requires same-writer result settlement");
        return events.map((event) => this.appendWithin(event, saved.bindingId));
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
    const result = this.write(() => this.appendTerminalWithin(input));
    if (result.notify) this.wakeTurn(input.binding.parent.turnId);
    return result.appended;
  }

  private appendTerminalWithin(input: { binding: LocalChildResultBinding; artifact: LocalChildResultArtifact; events: readonly LifecycleEvent[] }, recovering = false) {
      const binding = this.requireBinding(input.binding);
      const artifact = LocalChildResultArtifactSchema.parse(input.artifact);
      const events = input.events.map((event) => LifecycleEventSchema.parse(event));
      const terminal = this.requireTerminalBatch(binding, events);
      if (artifact.terminalEventId !== terminal.eventId)
        throw conflict("Child result requires its canonical attempt and turn terminal batch");
      const output = readChildResultArtifact(this.database, binding, artifact);
      if (output !== (terminal.type === "turn.completed" ? this.readCompletedOutput(binding.child, terminal) : ""))
        throw conflict("Child result differs from the canonical final answer");
      const appended = events.map((event) => this.appendWithin(event, binding.bindingId));
      const status = terminal.payload.outcome.status;
      const root = this.requireRoot(binding);
      const spawn = this.requireBindingSpawnCall(binding);
      const disposition = root.seal === "stopped" ? "root_stopped"
        : this.parentHasTerminated(binding.parent) ? "parent_terminal"
        // A captured Build root may still await its own recovery owner.
        // Its old spawn has no live supervisor to receive this result.
        : recovering || spawn.failed || this.graph.isEvicted(binding.parent.turnId) ? "spawn_unavailable" : null;
      this.inputs.admitChildResultWithin({ kind: "child_result", binding, artifact, status }, disposition);
      this.graph.recordResult(binding.child.turnId, artifact.artifactId);
      return { appended, notify: disposition === null };
  }

  private requireTerminalBatch(binding: LocalChildResultBinding, events: readonly LifecycleEvent[]) {
    const attempt = events[0];
    const terminal = events[1];
    this.assertEvents(binding.child, events);
    if (events.length !== 2 || !attempt || !isTerminal(terminal) ||
        attempt.sequence + 1 !== terminal.sequence ||
        attempt.type !== (terminal.type === "turn.completed" ? "run_attempt.succeeded" : terminal.type.replace("turn.", "run_attempt.")))
      throw conflict("Child result requires its canonical attempt and turn terminal batch");
    return terminal;
  }

  /** Resolve a graph epoch only for an exact, already physically authorized Local scope. */
  resolveGraphRoot(value: LocalTurnArtifactScope) {
    const scope = LocalTurnArtifactScopeSchema.parse(value);
    return this.guard(() => this.database.transaction(() => {
      const created = this.database.prepare(`SELECT event_json FROM events WHERE family='platform'
        AND stream_type='thread' AND stream_id=? AND sequence=1`).get(scope.threadId) as { event_json: string } | undefined;
      if (!created) return { status: "not_found" } as const;
      const event = PlatformEventSchema.parse(JSON.parse(created.event_json));
      if (event.type !== "thread.created" || event.scopeType !== "thread" ||
          event.scopeId !== scope.threadId || event.threadId !== scope.threadId || event.sequence !== 1 ||
          event.payload.thread.id !== scope.threadId || event.workspaceId !== event.payload.thread.workspaceId)
        throw new LocalPersistenceError("corrupt", "Graph Thread ownership record is inconsistent");
      if (event.workspaceId !== scope.workspaceId || event.payload.thread.userId !== scope.userId)
        return { status: "not_found" } as const;
      if (this.admissions.readGraphWorkerId(scope) === null) return { status: "not_found" } as const;
      const root = this.readRoot(scope.turnId);
      if (!root) return { status: "unavailable" } as const;
      if (!same(scope, root.root)) throw new LocalPersistenceError("corrupt", "Graph root differs from its admission");
      return { status: "available", input: { root: root.root, rootEpoch: root.rootEpoch } } as const;
    })());
  }

  resolveGraphTranscript(value: RootInput, childValue: LocalTurnArtifactScope, delegationId: LocalChildResultBinding["delegationId"]) {
    const input = RootInputSchema.parse(value);
    const child = LocalTurnArtifactScopeSchema.parse(childValue);
    return this.guard(() => this.database.transaction(() => {
      const root = this.requireRoot(input);
      const binding = this.readBinding(bindingKey(child.turnId));
      if (!binding || !same(binding.root, root.root) || !same(binding.parent, root.root) ||
          !same(binding.child, child) || binding.rootEpoch !== root.rootEpoch ||
          binding.delegationId !== delegationId || child.userId !== root.root.userId ||
          child.workspaceId !== root.root.workspaceId || !binding.parentToolStartedEventId ||
          !binding.parentToolCallId) return null;

      const workerId = this.requireGraphWorkerId(child);
      const rootWorkerId = this.requireGraphWorkerId(root.root);
      if (!this.graph.readTranscriptMember(root.root, root.rootEpoch, rootWorkerId, child, workerId)) return null;
      const started = this.database.prepare(`SELECT event_json FROM events WHERE event_id=? AND family='lifecycle'
        AND stream_type='turn' AND stream_id=?`).get(binding.parentToolStartedEventId, root.root.turnId) as { event_json: string } | undefined;
      const event = started && LifecycleEventSchema.parse(JSON.parse(started.event_json));
      if (!event || event.type !== "tool_call.started" || event.toolCallId !== binding.parentToolCallId ||
          event.payload.toolName !== SPAWN_TOOL || event.threadId !== root.root.threadId ||
          event.turnId !== root.root.turnId || event.runAttemptId !== root.root.runAttemptId ||
          event.producer.kind !== "runtime_kernel" || event.producer.id !== rootWorkerId)
        throw new LocalPersistenceError("corrupt", "Graph child has no exact parent spawn evidence");
      return { bindingId: binding.bindingId, workerId };
    })());
  }

  readNestedReply(input: RootInput, child: LocalTurnArtifactScope,
    owner: LocalChildResultBinding["delegationId"], nested: LocalChildResultBinding["delegationId"], generation: string) {
    return this.guard(() => this.database.transaction(() => {
      const admitted = this.resolveGraphTranscript(input, child, owner);
      const binding = this.readBinding(bindingKey(child.turnId));
      if (!admitted || !binding?.worker || binding.bindingId !== admitted.bindingId ||
          nested === binding.worker.id || generation !== nested + "_1") return null;
      // Transcript admission checks the canonical tail inside this transaction.
      // Apply the same bounded ancestry and first-terminal rules as the graph.
      const { entries, launches } = this.readNestedRoster(input, binding);
      const launch = launches.get(nested);
      if (!launch || launch.turn !== generation ||
          !entries.some(entry => entry.delegationId === nested && entry.status === "completed")) return null;
      return this.inbox.readReport(binding, nested, launch.call);
    })());
  }

  // The verified direct wait owns this exact child turn, even on failure or
  // interruption. Its roster is in launch order, with one entry per generation.
  private nestedReports(scope: RootInput, binding: LocalChildResultBinding) {
    const { entries, launches } = this.readNestedRoster(scope, binding);
    return entries.flatMap(({ delegationId, parentDelegationId, ownerTurnId, status, delivery, undeliveredMessages }) => {
      const launch = launches.get(delegationId);
      if (!launch?.turn) return []; // Legacy reviews lack a provable generation.
      const report = status === "completed" ? this.inbox.readReport(binding, delegationId, launch.call) : null;
      if (report && report.childTurnId !== launch.turn) throw conflict("Nested report generation changed");
      return [{
        ownerTurnId, parentDelegationId, delegationId, childTurnId: launch.turn,
        kind: launch.workspace ? "workspace" as const : "evidence" as const,
        status, delivery, undeliveredMessages: undeliveredMessages ?? null,
        reply: report?.text ?? null, truncated: report?.truncated ?? null,
        ownerDelivery: !report ? "unavailable" as const : report.unconfirmed ? "unconfirmed" as const : "accepted" as const,
      }];
    });
  }

  private protectedResult(scope: RootInput, result: { input: LocalChildResultInput; output: string },
    expected?: string | null, disposing = false) {
    // A terminal append disposes the direct claim before projecting the new
    // graph tail. It must neither read private reports nor depend on that tail.
    const reports = disposing ? [] : this.nestedReports(scope, result.input.binding);
    const encoded = reports.length ? JSON.stringify(reports) : null;
    const digest = encoded && createHash("sha256").update(encoded).digest("hex");
    if (!disposing && expected !== undefined && digest !== expected) throw conflict("Nested provider evidence changed");
    return {
      ...result, ...(reports.length ? { nestedReports: reports } : {}),
      providerBytes: result.input.artifact.byteLength + (encoded ? Buffer.byteLength(encoded) : 0),
      nestedDigest: digest,
    };
  }

  // requireGraphWorkerId has already verified the admission fingerprint.
  // getByTurn reconstructs the entire transcript, including private output.
  private graphDisplay(scope: LocalTurnArtifactScope, workerId: string, latestEventId: string | null) {
    const row = this.database.prepare(`SELECT
        json_extract(r.event_json,'$.payload.run.modelId') AS model,
        json_extract(p.event_json,'$.payload.item.content.configuration.reasoningEffort') AS effort,
        json_extract(t.event_json,'$.createdAt') AS settled
      FROM turn_admissions a
      JOIN events r ON r.event_id=a.run_event_id AND r.family='platform'
      JOIN events p ON p.event_id=a.prompt_event_id AND p.family='platform'
      LEFT JOIN events t ON t.event_id=? AND t.family='lifecycle' AND t.stream_type='turn'
        AND t.stream_id=a.turn_id AND t.thread_id=a.thread_id
        AND json_extract(t.event_json,'$.type') IN ('turn.completed','turn.failed','turn.interrupted')
        AND json_extract(t.event_json,'$.turnId')=a.turn_id AND json_extract(t.event_json,'$.threadId')=a.thread_id
        AND json_extract(t.event_json,'$.runAttemptId')=a.run_attempt_id AND json_extract(t.event_json,'$.producer.id')=?
      WHERE a.turn_id=? AND a.thread_id=? AND a.run_id=? AND a.run_attempt_id=? AND a.workspace_id=?`)
      .get(latestEventId, workerId, scope.turnId, scope.threadId, scope.runId, scope.runAttemptId, scope.workspaceId) as
      { model: unknown; effort: unknown; settled: unknown } | undefined;
    if (!row) throw conflict("Missing graph admission");
    return {
      modelId: ModelIdSchema.parse(row.model),
      reasoningEffort: row.effort === null ? undefined : ReasoningEffortSchema.parse(row.effort),
      settledAt: row.settled === null ? undefined : ProtocolTimestampSchema.parse(row.settled),
    };
  }

  // Read on the graph transaction and only through the admitted owner's watermark.
  // Launch receipts stay private. Only entries cross the graph boundary.
  private readNestedRoster(root: RootInput, binding: LocalChildResultBinding, sequence?: number) {
    const launches = new Map<string, {
      call: ToolCallId; turn: string | undefined; workspace: boolean; canParent: boolean;
    }>();
    const owner = binding.worker;
    const child = binding.child;
    if (!owner || sequence === 0) return { entries: [], launches };
    const admitted = this.resolveGraphTranscript(root, child, binding.delegationId);
    if (!admitted || admitted.bindingId !== binding.bindingId) throw conflict("Invalid nested worker owner");

    type Receipt = NonNullable<ObservedDelegation["inboxReceipt"]>;
    type Operation = NonNullable<ObservedDelegation["inspection" | "workerAction"]>;
    type Entry = Pick<ObservedDelegation, "delegationId" | "status" | "reportedModel" | "reportedReasoningEffort"> & {
      receipts: Map<string, Receipt["state"]>;
      operations: Map<string, Operation>;
      undeliveredMessages?: number;
      ownerTurnId: typeof child.turnId;
      parentDelegationId: LocalChildResultBinding["delegationId"];
      name: string;
      startedAt: string;
      updatedAt: string;
      sequence: number;
    };
    const roster = new Map<string, Entry>();

    const limit = 512;
    const rows = this.database.prepare(`SELECT sequence, event_id,
      json_remove(json_replace(event_json, '$.payload.cloudTask', 'Private worker assignment'),
        '$.payload.reportedReply', '$.payload.cloudPreview',
        '$.payload.messageTarget', '$.payload.messagesApplied') AS metadata
      FROM events WHERE family='lifecycle' AND stream_type='turn' AND stream_id=? AND thread_id=?
        AND sequence<=COALESCE(?, (SELECT MAX(sequence) FROM events WHERE family='lifecycle'
          AND stream_type='turn' AND stream_id=?)) AND json_extract(event_json,'$.type')='delegation.observed'
        AND json_extract(event_json,'$.payload.parentDelegationId') IS NOT NULL
      ORDER BY sequence LIMIT ?`).iterate(child.turnId, child.threadId, sequence ?? null, child.turnId, limit + 1) as
      Iterable<{ sequence: number; event_id: string; metadata: string }>;
    let count = 0;
    for (const row of rows) {
      if (++count > limit) throw conflict("Nested observation limit exceeded");
      const event = LifecycleEventSchema.parse(JSON.parse(row.metadata));
      if (event.type !== "delegation.observed" || event.sequence !== row.sequence || event.eventId !== row.event_id ||
          event.producer.kind !== "runtime_kernel" || event.producer.id !== admitted.workerId ||
          event.threadId !== child.threadId || event.turnId !== child.turnId || event.runAttemptId !== child.runAttemptId)
        throw conflict("Invalid nested worker evidence");
      const data = event.payload;
      const id = data.delegationId;
      const identity = observedDelegationIdentityInput("native", child.runAttemptId, data.providerChildId);
      const parent = data.parentDelegationId;
      if (data.provider !== "native" || !parent || id === owner.id || id === binding.delegationId ||
          id !== "dlg_" + createHash("sha256").update(identity).digest("hex") ||
          (data.childTurnId !== id + "_1" && (data.childTurnId !== undefined || data.cloudTask || parent !== owner.id)))
        throw conflict("Invalid nested worker identity");
      const previous = roster.get(id);
      const launch = launches.get(id);
      if (launch && (previous?.parentDelegationId !== parent || launch.turn !== data.childTurnId ||
          launch.workspace !== !!data.cloudTask)) throw conflict("Nested worker changed ownership");
      // Older first-hop reviews have no receipt, and older checkouts used
      // bare call IDs. Neither can prove a further delegation.
      const namespace = "nested:" + parent + ":";
      const scoped = !!data.cloudTask && data.providerChildId.startsWith(namespace);
      const call = ToolCallIdSchema.parse(data.providerChildId.slice(scoped ? namespace.length : 0, -2));
      if (!data.providerChildId.endsWith(":1")) throw conflict("Invalid nested worker index");
      if (!launch) launches.set(id, {
        call, turn: data.childTurnId, workspace: !!data.cloudTask,
        canParent: scoped && parent === owner.id && data.childTurnStarted === true,
      });
      if (parent !== owner.id) {
        const intermediate = roster.get(parent);
        // Only a previously opened workspace in this exact stream can own
        // a second hop. A late receipt may settle after its parent has ended.
        if (!intermediate || intermediate.parentDelegationId !== owner.id || !launches.get(parent)?.canParent ||
            (!previous && (intermediate.status !== "working" ||
              (!data.childTurnStarted && data.status !== "interrupted" && data.status !== "failed"))))
          throw conflict("Invalid intermediate worker");
        const prefix = "toolcall_" + parent + "_1_";
        const suffix = data.cloudTask ? "_spawn" : "_review";
        if (scoped !== !!data.cloudTask || !call.startsWith(prefix) || !call.endsWith(suffix) ||
            !/^(?:0|[1-9][0-9]*)$/u.test(call.slice(prefix.length, -suffix.length)))
          throw conflict("Invalid descendant launch");
      }
      // A late disposition can resolve a queue receipt without reopening the worker.
      const receipts = previous?.receipts ?? new Map<string, Receipt["state"]>();
      if (data.inboxReceipt) {
        const { messageId, state } = data.inboxReceipt;
        const prior = receipts.get(messageId);
        if (!prior || prior === "queued") receipts.set(messageId, state);
        if (receipts.size > 96) throw conflict("Nested inbox receipt limit exceeded");
      }
      // Match transitions by the original ID only inside this assignment.
      // A sequence is sufficient as the display key. Never expose raw call IDs.
      const operations = previous?.operations ?? new Map<string, Operation>();
      const operation = data.workerAction ?? data.inspection;
      if (operation) {
        const prior = operations.get(operation.id);
        if (!prior || (prior.state === "running" && prior.tool === operation.tool)) {
          operations.set(operation.id, { ...operation, id: prior?.id ?? String(event.sequence) });
          if (operations.size > 16) operations.delete(operations.keys().next().value!);
        }
      }
      if (previous && previous.status === data.status && data.undeliveredMessages !== undefined)
        previous.undeliveredMessages = data.undeliveredMessages;
      if (previous && (data.childTurnStarted || data.status === "unknown" ||
          (previous.status !== "working" && previous.status !== "unknown"))) continue;
      roster.set(id, {
        receipts, operations, undeliveredMessages: data.undeliveredMessages ?? previous?.undeliveredMessages,
        ownerTurnId: child.turnId, parentDelegationId: parent, delegationId: id,
        name: data.reportedAgentNickname ?? data.title, status: data.status,
        reportedModel: data.reportedModel, reportedReasoningEffort: data.reportedReasoningEffort,
        startedAt: previous?.startedAt ?? event.createdAt, updatedAt: event.createdAt, sequence: event.sequence,
      });
      if (roster.size > MAX_NESTED_WORKERS) throw conflict("Nested worker limit exceeded");
    }
    const entries = [...roster.values()].map(({ receipts, operations, ...entry }) => {
      const delivery = { queued: 0, applied: 0, cancelled: 0, uncertain: 0 };
      for (const state of receipts.values()) delivery[state]++;
      return { ...entry, delivery, inspections: [...operations.values()] };
    });
    return { entries, launches };
  }

  /** Bounded private custody view. Pre-projection roots require a separate recovery path. */
  async readGraph(
    value: RootInput,
    input: z.input<typeof LocalChildGraphPageSchema>,
    embeddedRequestLimit?: number,
  ) {
    const exact = RootInputSchema.parse(value);
    const page = LocalChildGraphPageSchema.parse(input);
    return this.guard(() => this.database.transaction(() => {
      const root = this.requireRoot(exact);
      const rootWorkerId = this.requireGraphWorkerId(root.root);
      const graph = this.graph.read(root.root, root.rootEpoch, page);
      if (graph.status === "unchanged") {
        this.graph.assertCanonicalMember(root.root, root.root, graph.rootMember, rootWorkerId);
        return { status: "unchanged", revision: graph.revision } as const;
      }
      if (graph.status !== "available") return graph;

      const readMember = (row: typeof graph.rootMember, scope: LocalTurnArtifactScope, workerId: string) => {
        this.graph.assertCanonicalMember(root.root, scope, row, workerId);
        return {
          sequence: row.sequence,
          executionEvidence: row.execution_evidence,
          latestEventId: row.event_id,
          latestEventType: row.event_type,
          projectedApprovals: {
            afterSequence: row.coverage_start,
            firstPending: root.seal === "stopped" || isTerminalEvidence(graph.rootMember.execution_evidence) ||
                isTerminalEvidence(row.execution_evidence) ? null : this.graph.firstPendingApproval(scope.turnId),
          },
        };
      };

      const pendingRequests = embeddedRequestLimit === undefined ? undefined : this.readPendingRequestsWithin(
        root, rootWorkerId, LocalChildGraphRequestPageSchema.parse({ limit: embeddedRequestLimit, after: null }),
        { childOnly: true },
      );
      if (pendingRequests?.status === "available" && pendingRequests.revision !== graph.revision)
        throw conflict("Pending requests do not match the canonical graph revision");

      return {
        status: "available",
        revision: graph.revision,
        ...(pendingRequests === undefined ? {} : { pendingRequests }),
        root: { scope: root.root, seal: root.seal, ...readMember(graph.rootMember, root.root, rootWorkerId) },
        children: graph.children.map((row) => {
          const binding = this.readBinding(bindingKey(row.turn_id));
          if (!binding || !same(binding.root, root.root) || !same(binding.parent, root.root) ||
              binding.rootEpoch !== root.rootEpoch)
            throw conflict("Graph child has no exact persisted delegation");
          const childWorkerId = this.requireGraphWorkerId(binding.child);
          const result = row.result_id ? this.inputs.readChildResultStateWithin(row.result_id) : null;
          if (row.result_id && (!result || !same(result.input.binding, binding)))
            throw conflict("Graph result has no exact canonical input");
          const thread = readLocalOwnedThread(this.database, binding.child, false);
          const member = readMember(row, binding.child, childWorkerId);
          const display = this.graphDisplay(binding.child, childWorkerId,
            isTerminalEvidence(member.executionEvidence) ? member.latestEventId : null);
          if (["completed", "failed", "interrupted"].includes(member.executionEvidence) && !display.settledAt)
            throw conflict("Graph terminal does not match the admitted worker");
          return {
            binding, name: thread.title, startedAt: thread.createdAt, ...display,
            ...member, result, nested: this.readNestedRoster(exact, binding, member.sequence).entries,
          };
        }),
        next: graph.next,
      } as const;
    })());
  }

  /** Private request references, paged independently of graph membership. */
  async readGraphPendingRequests(value: RootInput, input: z.input<typeof LocalChildGraphRequestPageSchema>) {
    const exact = RootInputSchema.parse(value);
    const page = LocalChildGraphRequestPageSchema.parse(input);
    return this.guard(() => this.database.transaction(() => {
      const root = this.requireRoot(exact);
      const workerId = this.requireGraphWorkerId(root.root);
      return this.readPendingRequestsWithin(root, workerId, page);
    })());
  }

  private readPendingRequestsWithin(
    root: z.infer<typeof RootRecordSchema>,
    workerId: string,
    page: z.infer<typeof LocalChildGraphRequestPageSchema>,
    options?: { childOnly: true },
  ) {
    const pending = this.graph.readPendingRequests(root.root, root.rootEpoch, root.seal === "stopped", workerId, page, options);
    if (pending.status !== "available") return pending;
    for (const turnId of new Set(pending.requests.map((request) => request.turnId))) {
      if (turnId === root.root.turnId) continue;
      const binding = this.readBinding(bindingKey(turnId));
      if (!binding || !same(binding.root, root.root) || !same(binding.parent, root.root) ||
          binding.rootEpoch !== root.rootEpoch)
        throw conflict("Pending request has no exact persisted delegation");
      this.graph.requireRequestMember(root.root, binding.child, this.requireGraphWorkerId(binding.child));
    }
    return pending;
  }

  projectChildGraphWithin(event: LifecycleEvent): void {
    if (event.type === "run_attempt.failed" || event.type === "run_attempt.interrupted" ||
        event.type === "turn.failed" || event.type === "turn.interrupted") {
      const registered = this.readRoot(event.turnId);
      if (registered) {
        const { root, rootEpoch } = registered;
        this.assertEvents(root, [event]);
        this.abandonPreparedProviderRequest({ root, rootEpoch }, "parent_terminal");
        if (event.type === "run_attempt.failed" || event.type === "run_attempt.interrupted") {
          this.inputs.disposeChildResultsWithin(root, "parent_terminal");
        }
      }
    }
    this.graph.projectLifecycle(event);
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

  /** Called by the authorized Native wait tool, after its ordinary lifecycle start. */
  async waitForChildResult(scope: RootInput, input: { toolCallId: ToolCallId; timeoutMs: number; signal: AbortSignal }) {
    const exact = ChildProviderScopeSchema.parse(scope);
    const toolCallId = ToolCallIdSchema.parse(input.toolCallId);
    const timeout = z.number().int().min(0).max(MAX_WAIT_MS).parse(input.timeoutMs);
    const deadline = performance.now() + timeout;
    const probe = () => {
      input.signal.throwIfAborted();
      if (this.closed) throw conflict("Local child wait writer is closed");
      return this.write(() => this.pinWaitWithin(exact, toolCallId, performance.now() >= deadline));
    };
    for (;;) {
      const ready = probe();
      if (ready) return ready;
      const wake = this.watchTurn(exact.root.turnId, Math.max(0, deadline - performance.now()), input.signal);
      try {
        const rechecked = probe();
        if (rechecked) return rechecked;
        await wake.ready;
      } finally {
        wake.dispose();
      }
    }
  }

  async verifyCompletedChildWait(scope: RootInput, value: ToolCallId) {
    const exact = ChildProviderScopeSchema.parse(scope);
    const toolCallId = ToolCallIdSchema.parse(value);
    return this.guard(() => this.database.transaction(() => {
      this.requireRoot(exact);
      this.requireAdmission(exact.root);
      const receipt = readChildWaitReceipt(this.database, exact, toolCallId);
      return receipt?.state === "completed" ? this.verifyWaitCompletion(receipt) : null;
    })());
  }

  async verifyFailedChildWait(scope: RootInput, value: ToolCallId) {
    const exact = ChildProviderScopeSchema.parse(scope);
    const toolCallId = ToolCallIdSchema.parse(value);
    return this.guard(() => this.database.transaction(() => {
      this.requireRoot(exact);
      this.requireAdmission(exact.root);
      const call = this.readWaitCall(exact.root, toolCallId);
      const settlement = call?.settlement;
      if (!call || (settlement?.type !== "tool_call.failed" && settlement?.type !== "tool_call.declined")) return null;
      const receipt = readChildWaitReceipt(this.database, exact, toolCallId);
      if (receipt) {
        if (receipt.state !== "released" || receipt.releasedEventId !== settlement.eventId || receipt.releasedEventType !== settlement.type)
          throw conflict("Unsuccessful child wait has no exact released pin receipt");
        this.verifyWaitPin(receipt, call);
      }
      const message = settlement.type === "tool_call.failed" ? settlement.payload.failure.message : settlement.payload.reason;
      const publicFailure = toPublicProtocolError(settlement.type === "tool_call.failed" ? settlement.payload.failure : { code: "policy_denied" });
      if (message !== publicFailure.message) throw conflict("Unsuccessful child wait has no exact public error message");
      return {
        scope: { ...exact.root, rootEpoch: exact.rootEpoch }, toolCallId,
        startedEventId: call.start.eventId, settledEventId: settlement.eventId, message,
      };
    })());
  }

  async readHistoricalChildWait(scope: RootInput, value: ToolCallId) {
    const exact = ChildProviderScopeSchema.parse(scope);
    const toolCallId = ToolCallIdSchema.parse(value);
    return this.guard(() => this.database.transaction(() => {
      this.requireRoot(exact);
      this.requireAdmission(exact.root);
      return this.readHistoricalChildWaitWithin(exact, toolCallId);
    })());
  }

  private readHistoricalChildWaitWithin(scope: RootInput, toolCallId: ToolCallId) {
    const receipt = readChildWaitReceipt(this.database, scope, toolCallId);
    if (receipt?.state !== "completed" || !receipt.result) return null;
    const artifactId = receipt.result.artifact.artifactId;
    const requestKey = this.inputs.readSettledChildResultRequestKeyWithin(artifactId);
    if (!requestKey) return null;
    const originating = readChildProviderReceiptByKey(this.database, scope, requestKey);
    if (originating?.state !== "settled" || !originating.inputIds.includes(artifactId))
      throw conflict("Historical child result has no exact settled provider receipt");
    const verified = this.verifyWaitCompletion(receipt);
    if (!verified.result || verified.waitCarrier.artifactId !== artifactId)
      throw conflict("Historical child wait result changed");
    const { requestId, fingerprint, state, evidence: { sha256, byteLength } } = originating;
    // Never add evidence retrospectively to a pre-existing provider transcript.
    const index = originating.inputIds.indexOf(artifactId);
    const result = this.protectedResult(scope, verified.result, originating.nestedReportDigests?.[index] ?? null);
    return { ...verified, result, waitCarrier: { ...verified.waitCarrier, artifactId },
      providerReceipt: { requestId, fingerprint, state, evidence: { sha256, byteLength } } };
  }

  private verifyProviderHistory(scope: RootInput, history: readonly HistoricalChildProviderProof[], requestId: string,
    fresh: readonly { providerBytes: number }[]): void {
    let bytes = fresh.reduce((total, result) => total + result.providerBytes, 0);
    for (const proof of history) {
      const historical = this.readHistoricalChildWaitWithin(scope, proof.toolCallId);
      if (!historical || historical.providerReceipt.requestId === requestId ||
          historical.marker.receiptId !== proof.receiptId || historical.waitCarrier.artifactId !== proof.artifactId ||
          historical.providerReceipt.requestId !== proof.providerRequestId || historical.providerReceipt.fingerprint !== proof.providerFingerprint ||
          historical.providerReceipt.evidence.sha256 !== proof.providerResponseSha256 ||
          historical.providerReceipt.evidence.byteLength !== proof.providerResponseByteLength)
        throw conflict("Historical child provider proof changed");
      bytes += historical.result.providerBytes;
      if (bytes > MAX_CHILD_PROVIDER_MANIFEST_BYTES)
        throw conflict("Historical child provider result bytes exceeded their bound");
    }
  }

  wakeCommittedLifecycle(events: readonly LifecycleEvent[]): void {
    for (const event of events) {
      if (isTerminal(event) || isAttemptTerminal(event) || isSpawnSettlement(event)) this.wakeTurn(event.turnId);
    }
  }

  closeWaits(): void {
    this.closed = true;
    for (const turnId of this.wakes.keys()) this.wakeTurn(turnId);
  }

  projectWaitSettlementWithin(event: LifecycleEvent, replay = false): void {
    if (!isSpawnSettlement(event)) return;
    const registered = this.readRoot(event.turnId);
    if (!registered) return;
    const { root, rootEpoch, seal } = registered;
    const scope = { root, rootEpoch };
    const receipt = readChildWaitReceipt(this.database, scope, event.toolCallId);
    if (!receipt && event.type !== "tool_call.completed") return;
    const call = this.readWaitCall(root, event.toolCallId);
    if (!call && !receipt && event.payload.toolName !== LOCAL_CHILD_WAIT_TOOL) return;
    if (!call || event.producer.kind !== "runtime_kernel") throw conflict("Child wait completion has no exact Native wait start");
    if (!receipt) throw conflict("Canonical child wait completion has no immutable result pin");
    if (event.type !== "tool_call.completed") {
      if (call.settlement?.type !== event.type || call.settlement.eventId !== event.eventId || receipt.state === "completed")
        throw conflict("Child wait release has no exact unsuccessful settlement");
      this.verifyWaitPin(receipt, call);
      if (receipt.state === "released") {
        if (!replay || receipt.releasedEventId !== event.eventId || receipt.releasedEventType !== event.type)
          throw conflict("Child wait release receipt has changed");
        return;
      }
      if (receipt.result) this.inputs.assertChildResultUnclaimedWithin(receipt.result.artifact.artifactId);
      releaseChildWaitReceipt(this.database, { ...receipt, state: "released", releasedEventId: event.eventId, releasedEventType: event.type });
      return;
    }
    if (receipt.state === "completed") {
      if (!replay || receipt.completedEventId !== event.eventId) throw conflict("Canonical child wait completion changed");
      this.verifyWaitCompletion(receipt);
      return;
    }
    if (receipt.state === "released" || replay || seal === "stopped") throw conflict("Child wait pin cannot complete under this root state");
    const completed = { ...receipt, state: "completed", completedEventId: event.eventId } as const;
    const verified = this.verifyWaitCompletion(completed);
    this.requireRunningRoot(root);
    if (verified.result && this.requireBindingSpawnCall(verified.result.input.binding).failed)
      throw conflict("Child wait result became unavailable before completion");
    completeChildWaitReceipt(this.database, completed);
  }

  private pinWaitWithin(scope: RootInput, toolCallId: ToolCallId, timedOut: boolean) {
    const root = this.requireRoot(scope);
    const call = this.readWaitCall(root.root, toolCallId);
    if (!call) throw conflict("Child wait has no exact canonical wait start");
    const prior = readChildWaitReceipt(this.database, scope, toolCallId);
    if (prior?.state === "completed") return this.verifyWaitCompletion(prior).marker;
    if (root.seal === "stopped" || call.settlement || prior?.state === "released") throw conflict("Child wait is no longer active");
    this.requireRunningRoot(scope.root);
    if (prior) {
      this.verifyWaitPin(prior, call);
      return waitMarker(prior);
    }
    const available = this.nextWaitPinWithin(scope, call.start);
    if (!available && !timedOut) return null;
    if (available?.binding.parentToolCallId === toolCallId) throw conflict("A spawn call cannot carry its child result");
    const receipt = { scope, toolCallId, state: "pinned", itemId: call.start.itemId, startedEventId: call.start.eventId,
      result: available ? { artifact: available.artifact, status: available.status } : null } as const;
    insertChildWaitPin(this.database, receipt);
    return waitMarker(receipt);
  }

  private nextWaitPinWithin(scope: RootInput, current: Extract<LifecycleEvent, { type: "tool_call.started" }>) {
    const candidates = this.inputs.listChildResultsWithin(scope.root, 0, MAX_CHILD_PROVIDER_INPUTS, scope.rootEpoch);
    let bytes = 0;
    for (const input of candidates) {
      bytes += this.protectedResult(scope, this.readProviderInput(scope, input, true)).providerBytes;
      if (bytes > MAX_CHILD_PROVIDER_INPUT_BYTES) return null;
      const earlierCallId = findChildWaitCall(this.database, input.artifact.artifactId);
      if (!earlierCallId) return input;

      // Only consecutive waits from the current provider batch can reserve a
      // larger prefix before that batch reaches provider dispatch.
      const batchId = current.payload.callBatchId;
      if (!batchId) return null;
      const earlierReceipt = readChildWaitReceipt(this.database, scope, earlierCallId);
      if (!earlierReceipt) throw conflict("Child result wait reservation has no exact receipt");
      if (earlierReceipt.state !== "completed") return null;
      const earlier = this.readWaitCall(scope.root, earlierCallId);
      if (!earlier || earlier.start.payload.callBatchId !== batchId ||
          earlier.start.sequence >= current.sequence || !earlier.settlement || earlier.settlement.sequence >= current.sequence) {
        return null;
      }
      const verified = this.verifyWaitCompletion(earlierReceipt);
      if (!verified.result || !same(verified.result.input, input)) {
        throw conflict("Child result wait reservation has changed its ordered result");
      }
    }
    return null;
  }

  private readWaitCall(root: LocalTurnArtifactScope, toolCallId: ToolCallId) {
    const rows = this.database.prepare(`SELECT event_json FROM events WHERE family='lifecycle' AND stream_type='turn'
      AND stream_id=? AND json_extract(event_json,'$.toolCallId')=?
      AND json_extract(event_json,'$.type') IN ('tool_call.started','tool_call.completed','tool_call.failed',
        'tool_call.declined','tool_call.interrupted') ORDER BY sequence LIMIT 3`)
      .all(root.turnId, toolCallId) as { event_json: string }[];
    const events = rows.map(({ event_json }) => LifecycleEventSchema.parse(JSON.parse(event_json)));
    const [start, settlement] = events;
    if (start?.type !== "tool_call.started" || start.payload.toolName !== LOCAL_CHILD_WAIT_TOOL) return null;
    this.assertEvents(root, events);
    if (events.length > 2 || events.some((event) => event.producer.kind !== "runtime_kernel") ||
        (settlement && (!isSpawnSettlement(settlement) || settlement.itemId !== start.itemId ||
          (settlement.payload.toolName !== undefined && settlement.payload.toolName !== LOCAL_CHILD_WAIT_TOOL) ||
          (settlement.payload.callBatchId !== undefined && settlement.payload.callBatchId !== start.payload.callBatchId))))
      throw conflict("Canonical child wait call changed scope or lifecycle state");
    return { start, settlement };
  }

  private verifyWaitPin(receipt: LocalChildWaitReceipt, call: NonNullable<ReturnType<LocalChildResults["readWaitCall"]>>) {
    if (call.start.eventId !== receipt.startedEventId || call.start.itemId !== receipt.itemId)
      throw conflict("Child wait receipt start has changed");
    if (!receipt.result) return null;
    const input = this.inputs.readChildResultByIdWithin(receipt.result.artifact.artifactId);
    if (!input || input.binding.parentToolCallId === receipt.toolCallId ||
        input.status !== receipt.result.status || !same(input.artifact, receipt.result.artifact))
      throw conflict("Child wait receipt has no exact child result");
    return this.readProviderInput(receipt.scope, input, false);
  }

  private verifyWaitCompletion(receipt: Extract<LocalChildWaitReceipt, { state: "completed" }>) {
    const call = this.readWaitCall(receipt.scope.root, receipt.toolCallId);
    const marker = waitMarker(receipt);
    if (!call || call.settlement?.type !== "tool_call.completed" || call.settlement.eventId !== receipt.completedEventId ||
        !same(call.settlement.payload.result, marker))
      throw conflict("Child wait receipt has no exact canonical completion");
    return { marker, result: this.verifyWaitPin(receipt, call), waitCarrier: {
      scope: { ...receipt.scope.root, rootEpoch: receipt.scope.rootEpoch },
      artifactId: receipt.result?.artifact.artifactId ?? null,
      toolCallId: receipt.toolCallId, startedEventId: receipt.startedEventId, completedEventId: receipt.completedEventId,
    } };
  }

  private watchTurn(turnId: string, timeout: number, signal: AbortSignal) {
    if (this.waiterCount >= MAX_WAITERS) throw conflict("Local child wait capacity exhausted");
    const callbacks = this.wakes.get(turnId) ?? new Set<() => void>();
    this.wakes.set(turnId, callbacks);
    this.waiterCount++;
    let wake!: () => void;
    const ready = new Promise<void>((resolve) => { wake = resolve; });
    const dispose = () => {
      if (!callbacks.delete(finish)) return;
      this.waiterCount--;
      if (callbacks.size === 0) this.wakes.delete(turnId);
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
    };
    const finish = () => { dispose(); wake(); };
    const timer = setTimeout(finish, timeout);
    callbacks.add(finish);
    signal.addEventListener("abort", finish, { once: true });
    if (signal.aborted) finish();
    return { ready, dispose };
  }

  private wakeTurn(turnId: string): void {
    for (const wake of this.wakes.get(turnId) ?? []) wake();
  }

  async previewProviderInputs(scope: RootInput, value: string) {
    const exact = ChildProviderScopeSchema.parse(scope);
    const requestId = ChildProviderRequestIdSchema.parse(value);
    return this.guard(() => this.database.transaction(() => {
      this.requireRoot(exact);
      this.requireAdmission(exact.root);
      const existing = readChildProviderReceipt(this.database, exact, requestId);
      if (existing) {
        if (existing.state === "prepared") this.requireProviderOpen(exact, requestId);
        const results = this.readProviderClaims(existing, existing.state === "prepared" ? "dispatch" : "verify");
        this.verifyProviderHistory(exact, existing.history ?? [], requestId, results);
        return { receipt: publicProviderReceipt(existing), results: existing.state === "prepared" ? results : [] };
      }
      this.requireProviderOpen(exact);
      return { receipt: null, results: this.pendingWaitCarriers(exact, MAX_CHILD_PROVIDER_INPUTS) };
    })());
  }

  async prepareProviderRequest(scope: RootInput, value: z.input<typeof ChildProviderPrepareSchema>) {
    const exact = ChildProviderScopeSchema.parse(scope);
    const input = ChildProviderPrepareSchema.parse(value);
    assertChildProviderManifest(input);
    return this.write(() => {
      const existing = readChildProviderReceipt(this.database, exact, input.requestId);
      if (existing) {
        this.verifyProviderReceipt(existing, input);
        if (!same(existing.nestedReportDigests ?? [], input.nestedReportDigests ?? []) ||
            !same(existing.inputIds, input.inputIds) || !same(existing.history ?? [], input.history ?? []))
          throw conflict("Provider request ordered input or history manifest changed");
        if (existing.state === "prepared") {
          this.requireProviderOpen(exact, input.requestId);
          this.readProviderClaims(existing, "dispatch");
        }
        return publicProviderReceipt(existing);
      }
      this.requireProviderOpen(exact);
      const carriers = this.pendingWaitCarriers(exact, input.inputIds.length);
      const results = carriers.map(({ input }) => input);
      if (carriers.some((carrier, i) => carrier.nestedDigest !== (input.nestedReportDigests?.[i] ?? null)))
        throw conflict("Provider request changed the nested report manifest");
      if (!same(results.map((result) => result.artifact.artifactId), input.inputIds))
        throw conflict("Provider request does not claim the exact ordered child result prefix");
      this.verifyProviderHistory(exact, input.history ?? [], input.requestId, carriers);
      const receipt = { ...input, scope: exact, state: "prepared" } as const;
      this.inputs.claimChildResultsWithin(results, childProviderReceiptKey(exact, input.requestId));
      if (results.length > 0) this.graph.advance(exact.root.turnId);
      writeChildProviderReceipt(this.database, receipt, true);
      return publicProviderReceipt(receipt);
    });
  }

  async dispatchProviderRequest(scope: RootInput, value: z.input<typeof ChildProviderLookupSchema>) {
    const exact = ChildProviderScopeSchema.parse(scope);
    const input = ChildProviderLookupSchema.parse(value);
    return this.write(() => {
      const receipt = this.requireProviderReceipt(exact, input);
      if (receipt.state !== "prepared") return { dispatchToken: null, receipt: publicProviderReceipt(receipt) };
      this.requireProviderOpen(exact, input.requestId);
      this.readProviderClaims(receipt, "dispatch");
      const dispatchToken = randomUUID();
      const dispatched = { ...receipt, state: "in_flight", dispatchToken } as const;
      writeChildProviderReceipt(this.database, dispatched, false);
      return { dispatchToken, receipt: publicProviderReceipt(dispatched) };
    });
  }

  async settleProviderRequest(scope: RootInput, value: z.input<typeof ChildProviderSettleSchema>) {
    const exact = ChildProviderScopeSchema.parse(scope);
    const input = ChildProviderSettleSchema.parse(value);
    const evidence = createResponseEvidence(input.responseJson);
    const settledReceipt = this.write(() => {
      const receipt = this.requireProviderReceipt(exact, input);
      if (receipt.state === "prepared" || receipt.state === "abandoned" || receipt.dispatchToken !== input.dispatchToken)
        throw conflict("Provider response has no exact dispatch authority");
      if (receipt.state === "settled") {
        if (!same(receipt.evidence, evidence)) throw conflict("Immutable provider response evidence changed");
        return publicProviderReceipt(receipt);
      }
      this.requireProviderOpen(exact, input.requestId);
      const results = this.readProviderClaims(receipt).map(({ input: result }) => result);
      this.inputs.acknowledgeChildResultsWithin(results, childProviderReceiptKey(exact, input.requestId));
      if (results.length > 0) this.graph.advance(exact.root.turnId);
      const settled = { ...receipt, state: "settled", evidence } as const;
      writeChildProviderReceipt(this.database, settled, false);
      return publicProviderReceipt(settled);
    });
    this.wakeTurn(exact.root.turnId);
    return settledReceipt;
  }

  async markProviderRequestAmbiguous(scope: RootInput, value: z.input<typeof ChildProviderTokenSchema>) {
    const exact = ChildProviderScopeSchema.parse(scope);
    const input = ChildProviderTokenSchema.parse(value);
    return this.write(() => {
      const receipt = this.requireProviderReceipt(exact, input);
      if (receipt.state === "prepared" || receipt.state === "abandoned" || receipt.dispatchToken !== input.dispatchToken)
        throw conflict("Provider ambiguity has no exact dispatch authority");
      if (receipt.state !== "in_flight") return publicProviderReceipt(receipt);
      const ambiguous = { ...receipt, state: "ambiguous" } as const;
      writeChildProviderReceipt(this.database, ambiguous, false);
      return publicProviderReceipt(ambiguous);
    });
  }

  private requireProviderOpen(scope: RootInput, preparedId?: string) {
    if (this.requireRoot(scope).seal === "stopped") throw conflict("Stopped root cannot dispatch provider requests");
    this.requireRunningRoot(scope.root);
    const active = this.activeProviderRequest(scope);
    if (active !== (preparedId ?? null)) throw conflict("Root already has an unresolved provider request");
  }

  assertProviderSuccessAllowedWithin(event: LifecycleEvent): void {
    if (event.type === "run_attempt.failed" || event.type === "run_attempt.interrupted" ||
        event.type === "turn.failed" || event.type === "turn.interrupted") this.inbox.cancel(event.turnId);
    if (isTerminal(event) && event.type !== "turn.completed") this.updateDelivery(event.turnId, null);
    if (event.type !== "run_attempt.succeeded" && event.type !== "turn.completed") return;
    this.inbox.assertComplete(event.turnId);
    const registered = this.readRoot(event.turnId);
    if (!registered) return;
    const { root, rootEpoch } = registered;
    const scope = { root, rootEpoch };
    this.assertEvents(root, [event]);
    this.updateDelivery(event.turnId, null, true);
    if (registered.seal === "stopped") throw conflict("Stopped root cannot append successful terminal evidence");
    if (this.activeProviderRequest(scope) !== null) throw conflict("Root cannot complete with an unresolved provider request");
    this.assertChildTerminalsWithin(scope);
    const [pending] = this.pendingProviderInputs(scope, 1);
    if (pending) throw conflict("Root cannot complete with an unclaimed child result");
  }

  private assertChildTerminalsWithin(scope: RootInput): void {
    const rows = this.database.prepare(`SELECT value FROM metadata WHERE substr(key,1,?)=?
      AND json_extract(CASE WHEN json_valid(value) THEN value END,'$.parent.turnId')=?
      AND json_extract(CASE WHEN json_valid(value) THEN value END,'$.parent.runAttemptId')=?
      AND json_extract(CASE WHEN json_valid(value) THEN value END,'$.rootEpoch')=?
      AND json_extract(CASE WHEN json_valid(value) THEN value END,'$.parentToolStartedEventId') IS NOT NULL`)
      .iterate(BINDING_PREFIX.length, BINDING_PREFIX, scope.root.turnId, scope.root.runAttemptId, scope.rootEpoch) as Iterable<StoredValue>;
    for (const row of rows) {
      const binding = this.requireBinding(LocalChildResultBindingSchema.parse(JSON.parse(row.value)));
      if (!same(binding.root, scope.root) || !same(binding.parent, scope.root) || !isTerminal(this.latest(binding.child)))
        throw conflict("Root cannot complete without exact registered child terminal evidence");
    }
  }

  private abandonPreparedProviderRequest(scope: RootInput, disposition: "root_stopped" | "parent_terminal"): boolean {
    // Recovery or terminal append only disposes an owned receipt. A claim with no active
    // pointer stays untouched for the existing orphan checks.
    const requestId = disposition === "root_stopped"
      ? this.activeProviderRequest(scope)
      : activeChildProviderRequest(this.database, scope);
    if (requestId === null) return false;
    const receipt = readChildProviderReceipt(this.database, scope, requestId);
    if (receipt?.state !== "prepared") return false;
    const claims = this.readProviderClaims(receipt, "dispose").map(({ input }) => input);
    this.inputs.abandonChildResultsWithin(claims, childProviderReceiptKey(scope, requestId), disposition);
    writeChildProviderReceipt(this.database, { ...receipt, state: "abandoned" }, false);
    return true;
  }

  private activeProviderRequest(scope: RootInput): string | null {
    const active = activeChildProviderRequest(this.database, scope);
    if (active === null && this.inputs.hasProviderClaimsWithin(scope.root, scope.rootEpoch))
      throw conflict("Root has child result claims without an active provider request");
    return active;
  }

  private pendingProviderInputs(scope: RootInput, limit: number) {
    const results = this.inputs.listChildResultsWithin(scope.root, 0, limit, scope.rootEpoch);
    let total = 0;
    return results.filter((result) => (total += result.artifact.byteLength) <= MAX_CHILD_PROVIDER_INPUT_BYTES)
      .map((result) => this.readProviderInput(scope, result, true));
  }

  private pendingWaitCarriers(scope: RootInput, limit: number) {
    const results = [];
    let bytes = 0;
    for (const result of this.pendingProviderInputs(scope, limit)) {
      const carried = this.readWaitCarrier(scope, result);
      if (!carried || (bytes += carried.providerBytes) > MAX_CHILD_PROVIDER_INPUT_BYTES) break;
      results.push(carried);
    }
    return results;
  }

  private readWaitCarrier(scope: RootInput, result: { input: LocalChildResultInput; output: string },
    expected?: string | null, disposing = false) {
    const artifactId = result.input.artifact.artifactId;
    const toolCallId = findChildWaitCall(this.database, artifactId);
    if (!toolCallId) return null;
    const receipt = readChildWaitReceipt(this.database, scope, toolCallId);
    if (!receipt) throw conflict("Child result wait reservation has no exact receipt");
    if (receipt.state !== "completed") return null;
    const verified = this.verifyWaitCompletion(receipt);
    if (!verified.result || verified.waitCarrier.artifactId !== artifactId || !same(verified.result, result))
      throw conflict("Child result wait carrier escaped the selected result");
    return { ...this.protectedResult(scope, result, expected, disposing), waitCarrier: { ...verified.waitCarrier, artifactId } };
  }

  private readProviderInput(scope: RootInput, input: LocalChildResultInput, requireAvailable: boolean) {
    const binding = this.requireInput(scope.root, input);
    if (!same(binding.root, scope.root) || binding.rootEpoch !== scope.rootEpoch)
      throw conflict("Child result escaped its exact root epoch");
    if (requireAvailable && this.requireBindingSpawnCall(binding).failed)
      throw conflict("Child result spawn became unavailable before provider dispatch");
    return { input, output: readChildResultArtifact(this.database, binding, input.artifact) };
  }

  private readProviderClaims(receipt: ChildProviderReceipt, mode: "verify" | "dispatch" | "dispose" = "verify") {
    const { scope, requestId, state, inputIds } = receipt;
    if (state !== "settled" && state !== "abandoned" && activeChildProviderRequest(this.database, scope) !== requestId)
      throw conflict("Provider request has no exact active receipt");
    const rowState = state === "abandoned" ? "cancelled" : state === "settled" ? "consumed" : "consuming";
    const results = this.inputs.readClaimedChildResultsWithin(inputIds, childProviderReceiptKey(scope, requestId), rowState);
    let order = 0;
    let bytes = 0;
    return results.map((result, i) => {
      const verified = this.readProviderInput(scope, result, mode === "dispatch");
      const carrier = this.readWaitCarrier(scope, verified, receipt.nestedReportDigests?.[i] ?? null, mode === "dispose");
      if (!carrier) throw conflict("Provider claim lacks its canonical wait carrier");
      bytes += carrier.providerBytes;
      if (result.order <= order || bytes > MAX_CHILD_PROVIDER_INPUT_BYTES) throw conflict("Provider request claim exceeded its ordered bounds");
      order = result.order;
      return carrier;
    });
  }

  private verifyProviderReceipt(receipt: ChildProviderReceipt, input: z.input<typeof ChildProviderLookupSchema>) {
    this.requireRoot(receipt.scope);
    this.requireAdmission(receipt.scope.root);
    if (receipt.fingerprint !== input.fingerprint) throw conflict("Provider request fingerprint changed");
    const results = this.readProviderClaims(receipt);
    this.verifyProviderHistory(receipt.scope, receipt.history ?? [], receipt.requestId, results);
  }

  private requireProviderReceipt(scope: RootInput, input: z.input<typeof ChildProviderLookupSchema>) {
    const receipt = readChildProviderReceipt(this.database, scope, input.requestId);
    if (!receipt) throw conflict("Provider request was not prepared");
    this.verifyProviderReceipt(receipt, input);
    return receipt;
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

  assertLifecycleOwnerWithin(event: LifecycleEvent, bindingId?: string): void {
    const binding = this.readBinding(bindingKey(event.turnId));
    if (binding?.bindingId !== bindingId)
      throw conflict("Child lifecycle append requires its exact indexed binding");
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
    if (this.readBinding(bindingKey(scope.turnId)) || this.graph.isEvicted(scope.turnId) || this.parentHasTerminated(scope))
      throw conflict("A registered child or terminal turn cannot become an active root");
  }

  private parentHasTerminated(scope: LocalTurnArtifactScope): boolean {
    const latest = this.latest(scope);
    if (isTerminal(latest)) {
      if (latest.producer.kind !== "runtime_kernel") throw conflict("Parent terminal has no Native producer");
      return true;
    }

    // A later ordinary event or repeated start cannot reopen a finished attempt.
    const row = this.database.prepare(`SELECT event_json FROM events WHERE family='lifecycle' AND stream_type='turn'
      AND stream_id=? AND json_extract(event_json,'$.type') IN
        ('run_attempt.started','run_attempt.succeeded','run_attempt.failed','run_attempt.interrupted')
      ORDER BY CASE WHEN json_extract(event_json,'$.type')='run_attempt.started' THEN 1 ELSE 0 END,
        sequence DESC LIMIT 1`).get(scope.turnId) as { event_json: string } | undefined;
    if (!row) throw conflict("Root admission has no canonical attempt boundary");
    const boundary = LifecycleEventSchema.parse(JSON.parse(row.event_json));
    this.assertEvents(scope, [boundary]);
    if (boundary.producer.kind !== "runtime_kernel") throw conflict("Parent attempt boundary has no Native producer");
    return isAttemptTerminal(boundary);
  }

  private readBinding(key: string) {
    const row = this.database.prepare("SELECT value FROM metadata WHERE key=?").get(key) as StoredValue | undefined;
    if (!row) return null;
    const binding = LocalChildResultBindingSchema.parse(JSON.parse(row.value));
    if (key !== bindingKey(binding.child.turnId)) throw conflict("Stored child binding is in the wrong scope");
    return binding;
  }

  private requireGraphWorkerId(scope: LocalTurnArtifactScope): string {
    const workerId = this.admissions.readGraphWorkerId(scope);
    if (workerId === null) throw conflict("Child graph scope differs from the canonical Native admission");
    return workerId;
  }

  private requireAdmission(scope: LocalTurnArtifactScope) {
    const admission = this.admissions.getByTurn(scope.turnId);
    if (!admission || admission.run.id !== scope.runId || admission.run.threadId !== scope.threadId ||
        admission.run.userId !== scope.userId || admission.run.workspaceId !== scope.workspaceId ||
        admission.runAttemptId !== scope.runAttemptId || admission.run.harnessSelection?.selection != null ||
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

function waitMarker(receipt: LocalChildWaitReceipt) {
  return { status: receipt.result?.status ?? "timeout", receiptId: receipt.startedEventId } as const;
}

function publicProviderReceipt(receipt: ChildProviderReceipt) {
  const { requestId, fingerprint, inputIds, history, state } = receipt;
  return state === "settled"
    ? { requestId, fingerprint, inputIds, history, state, evidence: receipt.evidence }
    : { requestId, fingerprint, inputIds, history, state };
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
