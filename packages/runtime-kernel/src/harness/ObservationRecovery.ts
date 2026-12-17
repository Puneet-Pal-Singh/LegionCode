import {
  HarnessPersistenceError,
  StoredHarnessSelectionSchema,
  createStableEventFingerprint,
  fingerprintHarnessObservation,
  rethrowHarnessCommitFailure,
  type StoredHarnessSelection,
  type StoredHarnessAttachment,
  type HarnessObservationCommit,
  type HarnessObservationAck,
} from "@repo/event-store";
import { HarnessSelectionSchema } from "@repo/platform-protocol";
import type { LifecycleEvent } from "@repo/platform-protocol/lifecycle";
import type { HarnessObservationCommitPort, HarnessObservationRecovery } from "./DelegatedHarnessPort.js";
import {
  HarnessObservationSchema,
  HarnessSessionSchema,
  type HarnessObservation,
  type HarnessSession,
} from "@repo/worker-protocol";

interface ObservationRepository {
  lookup(input: Omit<HarnessObservationCommit, "events">, evidence: string | null): Promise<HarnessObservationAck | null>;
  append(input: HarnessObservationCommit, evidence: string | null): Promise<HarnessObservationAck>;
  readRecovery(selection: StoredHarnessSelection, origin: StoredHarnessAttachment): Promise<{
    lifecycleEvents: LifecycleEvent[];
    lastSequence: number;
    externalTurnId: string | null;
    receipts: readonly {
      sequence: number;
      fingerprint: string;
      eventIds: readonly string[];
      observation: unknown;
      consumed: boolean;
    }[];
  }>;
}

type PendingRequest = HarnessObservationRecovery["pendingRequests"][number];
type RetainedEvidence = PendingRequest | Extract<
  HarnessObservation["payload"],
  { kind: "external_terminal" | "quiescence" }
>;
type ObservationRecoveryPort = Pick<HarnessObservationCommitPort, "lookup" | "commit" | "recover">;

export function createHarnessObservationRecovery(
  selection: StoredHarnessSelection,
  withRepository: <T>(operation: (repository: ObservationRepository) => Promise<T>) => Promise<T>,
): ObservationRecoveryPort {
  const admitted = StoredHarnessSelectionSchema.parse(selection);
  const withPort = <T>(operation: (port: ObservationRecovery) => Promise<T>) =>
    withRepository(repository => operation(new ObservationRecovery(repository, admitted)));
  return {
    async lookup(value) {
      const observation = HarnessObservationSchema.parse(value);
      return withPort((port) => port.lookup(observation));
    },
    async commit(value) {
      const observation = HarnessObservationSchema.parse(value.observation);
      const events = structuredClone(value.events);
      return withPort((port) => port.commit({ observation, events }));
    },
    async recover(value) {
      const session = HarnessSessionSchema.parse(value);
      return withPort((port) => port.recover(session));
    },
  };
}

/** Canonical observation and recovery half of the hosted port. The execution
 * route supplies a separate active-lease reply claim before mounting it.
 */
class ObservationRecovery implements ObservationRecoveryPort {
  private readonly selection: StoredHarnessSelection;
  private readonly authOwnerGeneration: number;

  constructor(
    private readonly repository: ObservationRepository,
    selection: StoredHarnessSelection,
  ) {
    this.selection = Object.freeze(StoredHarnessSelectionSchema.parse(selection));
    this.authOwnerGeneration = HarnessSelectionSchema.parse(
      JSON.parse(this.selection.selectionJson),
    ).authOwnerGeneration;
  }

  async lookup(observation: HarnessObservation) {
    const retained = this.retainedEvidence(observation);
    const ack = await this.repository.lookup(
      await this.commitIdentity(observation),
      retained === null ? null : JSON.stringify(observation),
    );
    return ack && { session: observation.session, committedSequence: ack.sequence };
  }

  async commit({ observation, events }: Parameters<HarnessObservationCommitPort["commit"]>[0]) {
    const retained = this.retainedEvidence(observation);
    if (retained !== null) assertCanonicalEvidence(retained, events);
    const commit = await this.commitIdentity(observation);
    try {
      const ack = await this.repository.append(
        { ...commit, events },
        retained === null ? null : JSON.stringify(observation),
      );
      return { session: observation.session, committedSequence: ack.sequence };
    } catch (error) {
      rethrowHarnessCommitFailure(error);
    }
  }

  async recover(session: HarnessSession): Promise<HarnessObservationRecovery> {
    const saved = await this.repository.readRecovery(this.selection, this.origin(session));
    const pending = new Set<string>();
    const eventsById = new Map<string, LifecycleEvent>();
    let canonicalTerminal = false;
    for (const event of saved.lifecycleEvents) {
      eventsById.set(event.eventId, event);
      if (event.type === "approval.requested") pending.add(requestKey("approval", event.approvalId, event.itemId));
      if (event.type === "user_input.requested") pending.add(requestKey("input", event.requestId, event.itemId));
      if (event.type === "approval.decided") pending.delete(requestKey("approval", event.approvalId, event.itemId));
      if (event.type === "user_input.responded" || event.type === "request.resolved")
        pending.delete(requestKey("input", event.requestId, event.itemId));
      if (event.type === "turn.completed" || event.type === "turn.failed" || event.type === "turn.interrupted")
        canonicalTerminal = true;
    }
    let terminal: HarnessObservationRecovery["terminal"] = null;
    let quiescence: HarnessObservationRecovery["quiescence"] = null;
    const requests = new Map<string, PendingRequest>();
    const origins = new Set<string>();
    let priorSequence = 0;
    let learnedExternalTurnId: string | null = null;
    for (const receipt of saved.receipts) {
      const observation = HarnessObservationSchema.parse(receipt.observation);
      if (!same(observation.session, session) || observation.sequence !== receipt.sequence ||
          receipt.sequence <= priorSequence || receipt.sequence > saved.lastSequence ||
          await fingerprintHarnessObservation(observation) !== receipt.fingerprint)
        corrupt("Recovery observation differs from its committed receipt");
      if (quiescence?.status === "quiescent")
        corrupt("Recovery observation follows proven quiescence");
      if ((learnedExternalTurnId !== null && observation.externalTurnId !== learnedExternalTurnId) ||
          (observation.externalTurnId !== null && observation.externalTurnId !== saved.externalTurnId))
        corrupt("Recovery observation changes its external turn identity");
      learnedExternalTurnId ??= observation.externalTurnId;
      priorSequence = receipt.sequence;
      const retained = this.retainedEvidence(observation);
      if (retained === null) corrupt("Unexpected private recovery evidence");
      if (terminal && retained.kind !== "quiescence" &&
          !("background" in retained && retained.background === true))
        corrupt("Recovery observation follows foreground terminal without background authority");
      const linkedEvents = receipt.eventIds.map((id) => {
        const event = eventsById.get(id);
        if (!event) corrupt("Recovery receipt references an unavailable canonical event");
        return event;
      });
      assertCanonicalEvidence(retained, linkedEvents);
      if (retained.kind === "external_terminal") terminal = retained;
      else if (retained.kind === "quiescence") quiescence = retained.evidence;
      else {
        const key = retained.kind === "approval_requested"
          ? requestKey("approval", retained.request.approvalId, retained.request.itemId!)
          : requestKey("input", retained.requestId, retained.itemId);
        const origin = createStableEventFingerprint(retained.replyTo);
        if (requests.has(key) || origins.has(origin)) corrupt("The same request was retained twice");
        origins.add(origin);
        requests.set(key, retained);
        // A durable claim survives an ambiguous delivery. It cannot make the
        // corresponding canonical request actionable again.
        if (receipt.consumed) pending.delete(key);
      }
    }
    const pendingRequests = [...pending].map((key) => {
      const request = requests.get(key);
      if (!request) corrupt("Pending canonical request has no durable origin");
      return request;
    });
    return {
      session,
      lifecycleEvents: saved.lifecycleEvents,
      lastSequence: saved.lastSequence,
      externalTurnId: saved.externalTurnId,
      terminal,
      quiescence,
      pendingRequests: canonicalTerminal ? [] : pendingRequests,
    };
  }

  private async commitIdentity(observation: HarnessObservation) {
    return {
      selection: this.selection,
      origin: this.origin(observation.session),
      sequence: observation.sequence,
      observationFingerprint: await fingerprintHarnessObservation(observation),
      learnedExternalTurnId: observation.externalTurnId,
    };
  }

  private origin(session: HarnessSession) {
    if (session.runAttemptId !== this.selection.runAttemptId)
      corrupt("Observation belongs to a different run attempt");
    return {
      instanceId: session.instanceId,
      externalSessionId: session.externalSessionId,
      processGeneration: session.processGeneration,
      authOwnerGeneration: this.authOwnerGeneration,
    };
  }

  private retainedEvidence(observation: HarnessObservation): RetainedEvidence | null {
    const { payload, session } = observation;
    if (payload.kind === "approval_requested" || payload.kind === "user_input_requested") {
      if (!same(payload.replyTo.session, session) ||
          payload.replyTo.authOwnerGeneration !== this.authOwnerGeneration)
        corrupt("Private request belongs to a different origin");
      if (payload.kind === "approval_requested" &&
          (payload.request.itemId === null || payload.request.itemId === payload.parentItemId))
        corrupt("Private approval has an invalid item");
      return payload;
    }
    if (payload.kind === "quiescence") {
      if (!same(payload.evidence.session, session)) corrupt("Quiescence belongs to a different origin");
      if (payload.evidence.status === "quiescent" && payload.evidence.observationIntegrity !== "complete")
        corrupt("Quiescence lacks complete observation evidence");
      return payload;
    }
    return payload.kind === "external_terminal" ? payload : null;
  }
}

function assertCanonicalEvidence(retained: RetainedEvidence, events: readonly LifecycleEvent[]): void {
  if (retained.kind === "external_terminal" || retained.kind === "quiescence") {
    if (events.length !== 0) corrupt("Provider terminal evidence cannot append canonical events");
    return;
  }
  if (retained.kind === "approval_requested") {
    const start = events.find((event) => event.type === "item.started" &&
      event.itemId === retained.request.itemId && event.payload.kind === "approval_request" &&
      event.payload.parentItemId === retained.parentItemId);
    const request = events.find((event) => event.type === "approval.requested" &&
      event.itemId === retained.request.itemId && event.approvalId === retained.request.approvalId);
    if (!start || !request || start.sequence >= request.sequence || !same(request.payload, {
      question: retained.request.question,
      options: retained.request.options,
      metadata: retained.request.metadata,
    }))
      corrupt("Private approval lacks its exact canonical request and parent item");
    return;
  }
  const start = events.find((event) => event.type === "item.started" &&
    event.itemId === retained.itemId && event.payload.kind === "user_input_request");
  const request = events.find((event) => event.type === "user_input.requested" &&
    event.itemId === retained.itemId && event.requestId === retained.requestId);
  if (!start || !request || start.sequence >= request.sequence || !same(request.payload, retained.payload))
    corrupt("Private question lacks its exact canonical request and item");
}

function requestKey(kind: "approval" | "input", requestId: string, itemId: string): string {
  return JSON.stringify([kind, requestId, itemId]);
}

function same(left: unknown, right: unknown): boolean {
  return createStableEventFingerprint(left) === createStableEventFingerprint(right);
}

function corrupt(message: string): never {
  throw new HarnessPersistenceError("corrupt", message);
}
