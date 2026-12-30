import type Database from "better-sqlite3";
import { ApprovalIdSchema, EventIdSchema, ItemIdSchema, RunAttemptIdSchema, TurnIdSchema, type LifecycleEvent } from "@repo/platform-protocol";
import { z } from "zod";
import { EventStoreError } from "./errors.js";
import type { LocalTurnArtifactScope } from "./local-turn-artifact-scope.js";

export const LocalChildGraphPageSchema = z.object({
  limit: z.number().int().min(1).max(100),
  unchangedRevision: z.number().int().positive().safe().optional(),
  after: z.object({
    root: TurnIdSchema,
    attemptId: RunAttemptIdSchema,
    epoch: z.string().min(1).max(128),
    revision: z.number().int().positive().safe(),
    turnId: TurnIdSchema,
  }).strict().nullable(),
}).strict();

export const LocalChildGraphRequestPageSchema = LocalChildGraphPageSchema.omit({ unchangedRevision: true }).extend({
  after: LocalChildGraphPageSchema.shape.after.unwrap().extend({
    sequence: z.number().int().positive().safe(),
  }).nullable(),
});

const PendingRequestSchema = z.object({
  turnId: TurnIdSchema,
  itemId: ItemIdSchema,
  eventId: EventIdSchema,
  sequence: z.number().int().positive().safe(),
}).and(z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("approval"), requestId: ApprovalIdSchema }),
  z.object({ kind: z.literal("user_input"), requestId: z.string().min(1).max(160) }),
]));

type ExecutionEvidence = "evicted" | "bound" | "started" | "attempt_terminal" | "completed" | "failed" | "interrupted";

type Member = {
  turn_id: LocalTurnArtifactScope["turnId"];
  root_turn_id: string;
  thread_id: string;
  attempt_id: string;
  worker_id: string;
  sequence: number;
  coverage_start: number;
  execution_evidence: ExecutionEvidence;
  event_type: LifecycleEvent["type"] | null;
  event_id: string | null;
  result_id: string | null;
};

export class LocalChildGraph {
  constructor(private readonly database: Database.Database) {}

  initialize(): void {
    this.database.exec(`
      CREATE TABLE IF NOT EXISTS local_child_graph_roots (
        turn_id TEXT PRIMARY KEY,
        epoch TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 9007199254740991)
      );
      CREATE TABLE IF NOT EXISTS local_child_graph_members (
        turn_id TEXT PRIMARY KEY,
        root_turn_id TEXT NOT NULL REFERENCES local_child_graph_roots(turn_id),
        thread_id TEXT NOT NULL,
        attempt_id TEXT NOT NULL,
        worker_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        coverage_start INTEGER NOT NULL,
        execution_evidence TEXT NOT NULL,
        event_type TEXT,
        event_id TEXT,
        result_id TEXT
      );
      CREATE INDEX IF NOT EXISTS local_child_graph_member_order
        ON local_child_graph_members(root_turn_id, turn_id);
      CREATE TABLE IF NOT EXISTS local_child_graph_approvals (
        turn_id TEXT NOT NULL REFERENCES local_child_graph_members(turn_id),
        approval_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        event_id TEXT NOT NULL,
        PRIMARY KEY (turn_id, approval_id)
      );
      CREATE INDEX IF NOT EXISTS local_child_graph_approval_order
        ON local_child_graph_approvals(turn_id, sequence);
      CREATE TABLE IF NOT EXISTS local_child_graph_request_roots (
        turn_id TEXT PRIMARY KEY REFERENCES local_child_graph_roots(turn_id)
      );
      CREATE TABLE IF NOT EXISTS local_child_graph_requests (
        root_turn_id TEXT NOT NULL REFERENCES local_child_graph_request_roots(turn_id),
        turn_id TEXT NOT NULL REFERENCES local_child_graph_members(turn_id),
        sequence INTEGER NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('approval','user_input')),
        request_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        event_id TEXT NOT NULL,
        PRIMARY KEY(root_turn_id,turn_id,sequence),
        UNIQUE(turn_id,kind,request_id,item_id)
      );
    `);
  }

  open(root: LocalTurnArtifactScope, epoch: string, workerId: string, latest: LifecycleEvent | null): void {
    this.database.prepare("INSERT INTO local_child_graph_roots VALUES (?, ?, 1)").run(root.turnId, epoch);
    this.insertMember(root.turnId, root, workerId, "started", latest);
    this.database.prepare("INSERT INTO local_child_graph_request_roots VALUES (?)").run(root.turnId);
  }

  attach(rootTurnId: string, child: LocalTurnArtifactScope, workerId: string): void {
    if (!this.advance(rootTurnId)) return;
    this.insertMember(rootTurnId, child, workerId, "bound", null);
  }

  private insertMember(
    rootTurnId: string,
    scope: LocalTurnArtifactScope,
    workerId: string,
    evidence: ExecutionEvidence,
    latest: LifecycleEvent | null,
  ): void {
    this.database.prepare(`INSERT INTO local_child_graph_members
      (turn_id,root_turn_id,thread_id,attempt_id,worker_id,sequence,coverage_start,execution_evidence,event_type,event_id)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run(scope.turnId, rootTurnId, scope.threadId, scope.runAttemptId, workerId, latest?.sequence ?? 0,
        latest?.sequence ?? 0, evidence, latest?.type ?? null, latest?.eventId ?? null);
  }

  advance(rootTurnId: string): boolean {
    return this.database.prepare(`UPDATE local_child_graph_roots SET revision=revision+1
      WHERE turn_id=?`).run(rootTurnId).changes === 1;
  }

  isEvicted(turnId: string): boolean {
    return Boolean(this.database.prepare(`SELECT 1 FROM local_child_graph_members
      WHERE turn_id=? AND execution_evidence='evicted'`).get(turnId));
  }

  // Graph custody only. Never synthesize a turn event, sequence or result.
  evict(root: LocalTurnArtifactScope, scope: LocalTurnArtifactScope, workerId: string): boolean {
    const member = this.database.prepare("SELECT * FROM local_child_graph_members WHERE turn_id=?")
      .get(scope.turnId) as Member | undefined;
    if (!member || isTerminalEvidence(member.execution_evidence)) return false;
    this.assertCanonicalMember(root, scope, member, workerId);
    this.database.prepare("UPDATE local_child_graph_members SET execution_evidence='evicted' WHERE turn_id=?")
      .run(scope.turnId);
    this.advance(member.root_turn_id);
    this.clearRequests(member.root_turn_id, scope.turnId);
    return true;
  }

  private clearRequests(root: string, turn: string): void {
    this.database.prepare("DELETE FROM local_child_graph_approvals WHERE turn_id=?").run(turn);
    this.database.prepare("DELETE FROM local_child_graph_requests WHERE root_turn_id=? AND turn_id=?").run(root, turn);
  }

  projectLifecycle(event: LifecycleEvent): void {
    const member = this.database.prepare("SELECT * FROM local_child_graph_members WHERE turn_id=?")
      .get(event.turnId) as Member | undefined;
    if (!member) return;
    if (member.thread_id !== event.threadId || member.attempt_id !== event.runAttemptId ||
        member.worker_id !== event.producer.id || member.sequence + 1 !== event.sequence)
      throw new EventStoreError("corrupt_event_stream", "Graph lifecycle conflicts with its admitted scope or sequence");
    const incomingEvidence = executionEvidence(event);
    const evidence = incomingEvidence === "started" && isTerminalEvidence(member.execution_evidence)
      ? null
      : incomingEvidence;
    this.database.prepare(`UPDATE local_child_graph_members
      SET sequence=?,event_type=?,event_id=?,execution_evidence=COALESCE(?,execution_evidence) WHERE turn_id=?`)
      .run(event.sequence, event.type, event.eventId, evidence, event.turnId);
    this.advance(member.root_turn_id);
    if (isTerminalEvidence(incomingEvidence)) {
      this.clearRequests(member.root_turn_id, event.turnId);
      return;
    }
    if (isTerminalEvidence(member.execution_evidence)) return;
    this.projectRequest(member.root_turn_id, event);
    if (event.type === "approval.requested") {
      this.database.prepare(`INSERT INTO local_child_graph_approvals VALUES (?, ?, ?, ?)
        ON CONFLICT(turn_id,approval_id) DO UPDATE SET sequence=excluded.sequence,event_id=excluded.event_id`)
        .run(event.turnId, event.approvalId, event.sequence, event.eventId);
    } else if (event.type === "approval.decided") {
      this.database.prepare("DELETE FROM local_child_graph_approvals WHERE turn_id=? AND approval_id=?")
        .run(event.turnId, event.approvalId);
    }
  }

  private projectRequest(rootTurnId: string, event: LifecycleEvent): void {
    switch (event.type) {
      case "approval.requested":
      case "user_input.requested": {
        const kind = event.type === "approval.requested" ? "approval" : "user_input";
        const requestId = event.type === "approval.requested" ? event.approvalId : event.requestId;
        this.database.prepare(`INSERT INTO local_child_graph_requests
          (root_turn_id,turn_id,sequence,kind,request_id,item_id,event_id)
          SELECT turn_id,?,?,?,?,?,? FROM local_child_graph_request_roots WHERE turn_id=?
          ON CONFLICT(turn_id,kind,request_id,item_id) DO UPDATE
          SET sequence=excluded.sequence,event_id=excluded.event_id`)
          .run(event.turnId, event.sequence, kind, requestId, event.itemId, event.eventId, rootTurnId);
        return;
      }
      case "approval.decided":
      case "user_input.responded":
      case "request.resolved": {
        const kind = event.type === "approval.decided" ? "approval" : "user_input";
        const requestId = event.type === "approval.decided" ? event.approvalId : event.requestId;
        this.database.prepare(`DELETE FROM local_child_graph_requests
          WHERE turn_id=? AND kind=? AND request_id=? AND item_id=?`)
          .run(event.turnId, kind, requestId, event.itemId);
      }
    }
  }

  completedResultId(root: LocalTurnArtifactScope, child: LocalTurnArtifactScope) {
    const member = this.database.prepare(`SELECT result_id FROM local_child_graph_members
      WHERE turn_id=? AND root_turn_id=? AND attempt_id=? AND execution_evidence='completed'`)
      .get(child.turnId, root.turnId, child.runAttemptId) as Pick<Member, "result_id"> | undefined;
    return member?.result_id;
  }

  recordResult(turnId: string, artifactId: string): void {
    const member = this.database.prepare("SELECT result_id,root_turn_id FROM local_child_graph_members WHERE turn_id=?")
      .get(turnId) as Pick<Member, "result_id" | "root_turn_id"> | undefined;
    if (!member || member.result_id === artifactId) return;
    if (member.result_id) throw new EventStoreError("corrupt_event_stream", "Graph result identity changed");
    this.database.prepare("UPDATE local_child_graph_members SET result_id=? WHERE turn_id=?").run(artifactId, turnId);
    this.advance(member.root_turn_id);
  }

  read(root: LocalTurnArtifactScope, epoch: string, { after, limit, unchangedRevision }: z.infer<typeof LocalChildGraphPageSchema>) {
    const revision = (this.database.prepare("SELECT revision FROM local_child_graph_roots WHERE turn_id=? AND epoch=?")
      .get(root.turnId, epoch) as { revision: number } | undefined)?.revision;
    if (revision === undefined) return { status: "unavailable" } as const;
    if (after && (after.root !== root.turnId || after.attemptId !== root.runAttemptId ||
        after.epoch !== epoch || after.revision !== revision || after.turnId === root.turnId ||
        !this.database.prepare("SELECT 1 FROM local_child_graph_members WHERE turn_id=? AND root_turn_id=?")
          .get(after.turnId, root.turnId)))
      return { status: "stale" } as const;
    const rootMember = this.database.prepare("SELECT * FROM local_child_graph_members WHERE turn_id=?")
      .get(root.turnId) as Member | undefined;
    if (!rootMember) throw new EventStoreError("corrupt_event_stream", "Registered graph lacks its root member");
    if (!after && revision === unchangedRevision) return { status: "unchanged", revision, rootMember } as const;
    const children = this.database.prepare(`SELECT * FROM local_child_graph_members
      WHERE root_turn_id=? AND turn_id>? AND turn_id<>? ORDER BY turn_id LIMIT ?`)
      .all(root.turnId, after?.turnId ?? "", root.turnId, limit + 1) as Member[];
    const page = children.slice(0, limit);
    const tail = page.at(-1);
    return {
      status: "available",
      revision,
      rootMember,
      children: page,
      next: tail && children.length > limit ? { root: root.turnId, attemptId: root.runAttemptId, epoch, revision, turnId: tail.turn_id } : null,
    } as const;
  }

  readPendingRequests(
    root: LocalTurnArtifactScope,
    epoch: string,
    rootStopped: boolean,
    workerId: string,
    { after, limit }: z.infer<typeof LocalChildGraphRequestPageSchema>,
    { childOnly = false }: { childOnly?: boolean } = {},
  ) {
    const head = this.database.prepare(`SELECT roots.revision, members.*
      FROM local_child_graph_request_roots request_roots
      JOIN local_child_graph_roots roots ON roots.turn_id=request_roots.turn_id
      JOIN local_child_graph_members members ON members.turn_id=roots.turn_id AND members.root_turn_id=roots.turn_id
      WHERE roots.turn_id=? AND roots.epoch=? AND members.thread_id=? AND members.attempt_id=?`)
      .get(root.turnId, epoch, root.threadId, root.runAttemptId) as
      (Member & { revision: number }) | undefined;
    if (!head) return { status: "unavailable", reason: "requests_not_indexed" } as const;
    this.assertCanonicalMember(root, root, head, workerId);
    const { revision } = head;
    const terminal = rootStopped || isTerminalEvidence(head.execution_evidence);
    if (after && (childOnly || after.root !== root.turnId || after.attemptId !== root.runAttemptId ||
        after.epoch !== epoch || after.revision !== revision || terminal ||
        !this.database.prepare(`SELECT 1 FROM local_child_graph_requests
          WHERE root_turn_id=? AND turn_id=? AND sequence=?`).get(root.turnId, after.turnId, after.sequence)))
      return { status: "stale" } as const;
    const coverage = { rootAfterSequence: head.coverage_start, childrenAfterSequence: 0 } as const;
    const rows = terminal ? [] : this.database.prepare(`SELECT turn_id AS turnId, item_id AS itemId, event_id AS eventId,
        sequence, kind, request_id AS requestId FROM local_child_graph_requests
      WHERE root_turn_id=? AND (turn_id,sequence)>(?,?)
        ${childOnly ? "AND turn_id<>root_turn_id" : ""} ORDER BY turn_id,sequence LIMIT ?`)
      .all(root.turnId, after?.turnId ?? "", after?.sequence ?? 0, limit + 1);
    const requests = rows.slice(0, limit).map((row) => PendingRequestSchema.parse(row));
    const canonicalRequest = this.database.prepare(`SELECT 1 FROM events
      JOIN local_child_graph_members member ON member.turn_id=events.stream_id
      WHERE events.event_id=? AND events.family='lifecycle' AND events.stream_type='turn'
      AND member.root_turn_id=? AND member.turn_id=? AND events.turn_id=member.turn_id
      AND events.thread_id=member.thread_id AND events.sequence=? AND events.sequence<=member.sequence
      AND json_extract(events.event_json,'$.runAttemptId')=member.attempt_id
      AND json_extract(events.event_json,'$.producer.id')=member.worker_id
      AND json_extract(events.event_json,'$.itemId')=?
      AND json_extract(events.event_json,'$.type')=?
      AND json_extract(events.event_json,?)=?`);
    for (const request of requests) {
      const approval = request.kind === "approval";
      if (!canonicalRequest.get(request.eventId, root.turnId, request.turnId, request.sequence, request.itemId,
        approval ? "approval.requested" : "user_input.requested",
        approval ? "$.approvalId" : "$.requestId", request.requestId))
        throw new EventStoreError("corrupt_event_stream", "Pending request has no exact canonical lifecycle event");
    }
    const tail = requests.at(-1);
    return {
      status: "available",
      revision,
      coverage,
      limit,
      requests,
      next: tail && rows.length > limit
        ? { root: root.turnId, attemptId: root.runAttemptId, epoch, revision, turnId: tail.turnId, sequence: tail.sequence }
        : null,
    } as const;
  }

  readTranscriptMember(
    root: LocalTurnArtifactScope, epoch: string, rootWorkerId: string,
    child: LocalTurnArtifactScope, childWorkerId: string,
  ): boolean {
    const parent = this.database.prepare(`SELECT members.* FROM local_child_graph_roots roots
      JOIN local_child_graph_members members ON members.turn_id=roots.turn_id
      WHERE roots.turn_id=? AND roots.epoch=?`).get(root.turnId, epoch) as Member | undefined;
    if (!parent) return false;
    this.assertCanonicalMember(root, root, parent, rootWorkerId);
    const member = this.database.prepare(`SELECT * FROM local_child_graph_members
      WHERE turn_id=? AND root_turn_id=? AND turn_id<>root_turn_id`).get(child.turnId, root.turnId) as Member | undefined;
    if (!member) return false;
    this.assertCanonicalMember(root, child, member, childWorkerId);
    return true;
  }

  requireRequestMember(root: LocalTurnArtifactScope, scope: LocalTurnArtifactScope, workerId: string): void {
    const member = this.database.prepare("SELECT * FROM local_child_graph_members WHERE turn_id=?")
      .get(scope.turnId) as Member | undefined;
    if (!member || isTerminalEvidence(member.execution_evidence))
      throw new EventStoreError("corrupt_event_stream", "Pending request escaped its active graph member");
    this.assertCanonicalMember(root, scope, member, workerId);
  }

  assertCanonicalMember(
    root: LocalTurnArtifactScope,
    scope: LocalTurnArtifactScope,
    member: Member,
    workerId: string,
  ): void {
    const latest = this.database.prepare(`SELECT sequence,event_id FROM events
      WHERE family='lifecycle' AND stream_type='turn' AND stream_id=? ORDER BY sequence DESC LIMIT 1`)
      .get(scope.turnId) as { sequence: number; event_id: string } | undefined;
    if (member.root_turn_id !== root.turnId || member.turn_id !== scope.turnId ||
        member.thread_id !== scope.threadId || member.worker_id !== workerId ||
        member.attempt_id !== scope.runAttemptId || member.sequence !== (latest?.sequence ?? 0) ||
        member.event_id !== (latest?.event_id ?? null))
      throw new EventStoreError("corrupt_event_stream", "Child graph is out of sync with its canonical member");
  }

  firstPendingApproval(turnId: string) {
    return (this.database.prepare(`SELECT approval_id, sequence, event_id FROM local_child_graph_approvals
      WHERE turn_id=? ORDER BY sequence LIMIT 1`).get(turnId) as
      { approval_id: string; sequence: number; event_id: string } | undefined) ?? null;
  }
}

function executionEvidence(event: LifecycleEvent): ExecutionEvidence | null {
  switch (event.type) {
    case "run_attempt.started": return "started";
    case "run_attempt.succeeded":
    case "run_attempt.failed":
    case "run_attempt.interrupted": return "attempt_terminal";
    case "turn.completed": return "completed";
    case "turn.failed": return "failed";
    case "turn.interrupted": return "interrupted";
    default: return null;
  }
}


export function isTerminalEvidence(evidence: ExecutionEvidence | null): boolean {
  return evidence === "evicted" || evidence === "attempt_terminal" || evidence === "completed" || evidence === "failed" || evidence === "interrupted";
}
