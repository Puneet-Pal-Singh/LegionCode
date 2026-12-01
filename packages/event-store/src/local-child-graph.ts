import type Database from "better-sqlite3";
import { RunAttemptIdSchema, TurnIdSchema, type LifecycleEvent } from "@repo/platform-protocol";
import { z } from "zod";
import { EventStoreError } from "./errors.js";
import type { LocalTurnArtifactScope } from "./local-turn-artifact-scope.js";

export const LocalChildGraphPageSchema = z.object({
  limit: z.number().int().min(1).max(100),
  after: z.object({
    root: TurnIdSchema,
    attemptId: RunAttemptIdSchema,
    epoch: z.string().min(1).max(128),
    revision: z.number().int().positive().safe(),
    turnId: TurnIdSchema,
  }).strict().nullable(),
}).strict();

type ExecutionEvidence = "bound" | "started" | "attempt_terminal" | "completed" | "failed" | "interrupted";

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
    `);
  }

  open(root: LocalTurnArtifactScope, epoch: string, workerId: string, latest: LifecycleEvent | null): void {
    this.database.prepare("INSERT INTO local_child_graph_roots VALUES (?, ?, 1)").run(root.turnId, epoch);
    this.insertMember(root.turnId, root, workerId, "started", latest);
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

  projectLifecycle(event: LifecycleEvent): void {
    const member = this.database.prepare("SELECT * FROM local_child_graph_members WHERE turn_id=?")
      .get(event.turnId) as Member | undefined;
    if (!member) return;
    if (member.thread_id !== event.threadId || member.attempt_id !== event.runAttemptId ||
        member.worker_id !== event.producer.id || member.sequence + 1 !== event.sequence)
      throw new EventStoreError("corrupt_event_stream", "Graph lifecycle conflicts with its admitted scope or sequence");
    this.database.prepare(`UPDATE local_child_graph_members
      SET sequence=?,event_type=?,event_id=?,execution_evidence=COALESCE(?,execution_evidence) WHERE turn_id=?`)
      .run(event.sequence, event.type, event.eventId, executionEvidence(event), event.turnId);
    this.advance(member.root_turn_id);
    if (event.type === "approval.requested") {
      this.database.prepare(`INSERT INTO local_child_graph_approvals VALUES (?, ?, ?, ?)
        ON CONFLICT(turn_id,approval_id) DO UPDATE SET sequence=excluded.sequence,event_id=excluded.event_id`)
        .run(event.turnId, event.approvalId, event.sequence, event.eventId);
    } else if (event.type === "approval.decided") {
      this.database.prepare("DELETE FROM local_child_graph_approvals WHERE turn_id=? AND approval_id=?")
        .run(event.turnId, event.approvalId);
    }
  }

  recordResult(turnId: string, artifactId: string): void {
    const member = this.database.prepare("SELECT result_id,root_turn_id FROM local_child_graph_members WHERE turn_id=?")
      .get(turnId) as Pick<Member, "result_id" | "root_turn_id"> | undefined;
    if (!member || member.result_id === artifactId) return;
    if (member.result_id) throw new EventStoreError("corrupt_event_stream", "Graph result identity changed");
    this.database.prepare("UPDATE local_child_graph_members SET result_id=? WHERE turn_id=?").run(artifactId, turnId);
    this.advance(member.root_turn_id);
  }

  read(root: LocalTurnArtifactScope, epoch: string, { after, limit }: z.infer<typeof LocalChildGraphPageSchema>) {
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
