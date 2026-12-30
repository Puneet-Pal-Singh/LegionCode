import type Database from "better-sqlite3";
import { z } from "zod";
import {
  HarnessNextSelectionSchema, RunAttemptIdSchema, ThreadIdSchema, TurnIdSchema,
  UserIdSchema, WorkspaceIdSchema, type LifecycleEvent,
} from "@repo/platform-protocol";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const task = z.object({
  id: digest, thread: ThreadIdSchema, workspace: WorkspaceIdSchema, user: UserIdSchema,
  parent: TurnIdSchema, attempt: RunAttemptIdSchema, source: TurnIdSchema,
  child: TurnIdSchema, childAttempt: RunAttemptIdSchema, target: HarnessNextSelectionSchema,
  patch: digest, account: digest.nullable(), focus: z.string().max(128),
  state: z.enum(["queued", "dispatching", "running", "completed", "cancelled", "failed", "uncertain"]),
  receipt: digest.optional(), answer: z.string().max(12000).optional(),
  failure: z.string().max(512).optional(), retryable: z.boolean().default(false),
  delivery: z.enum(["waiting", "pending", "parent", "chat"]).default("waiting"),
  previous: digest.optional(),
  parentItem: z.string().optional(),
}).strict();
type Task = z.infer<typeof task>;
const prefix = "patch-review-v1:";

// A private projection in the local writer. The immutable patch remains in its
// original lifecycle stream. No account or provider session identifier is exposed.
export class LocalReviewTasks {
  constructor(private readonly db: Database.Database) {}

  insert(input: z.input<typeof task>) {
    const value = task.parse(input);
    this.db.prepare("INSERT INTO metadata(key,value) VALUES (?,?)")
      .run(prefix + value.child, JSON.stringify(value));
  }

  private get(child: string): Task | undefined {
    const row = this.db.prepare("SELECT value FROM metadata WHERE key=?").get(prefix + child) as { value: string } | undefined;
    return row && task.parse(JSON.parse(row.value));
  }

  list(thread: string) {
    const rows = this.db.prepare(`SELECT value FROM metadata WHERE key GLOB 'patch-review-v1:*'
      AND json_extract(value,'$.thread')=? ORDER BY rowid`).all(thread) as { value: string }[];
    return rows.map(row => task.parse(JSON.parse(row.value)));
  }

  private update(value: Task, change: Partial<Task>) {
    const next = task.parse({ ...value, ...change });
    if (this.db.prepare("UPDATE metadata SET value=? WHERE key=?").run(JSON.stringify(next), prefix + value.child).changes !== 1)
      throw new Error("Review task disappeared");
  }

  dispatch(child: string) {
    const value = this.get(child);
    if (!value || value.state !== "queued") throw new Error("Review already dispatched");
    this.update(value, { state: "dispatching" });
  }

  started(child: string, receipt: string) {
    const value = this.get(child);
    if (!value || value.state !== "dispatching") throw new Error("Unexpected review receipt");
    this.update(value, { state: "running", receipt });
  }

  failure(child: string, failure: string, retryable: boolean) {
    const value = this.get(child);
    if (!value || value.delivery !== "waiting") throw new Error("Review already settled");
    this.update(value, { failure, retryable });
  }

  acknowledge(thread: string, id: string) {
    const value = this.list(thread).find(entry => entry.id === id);
    if (value?.delivery === "pending") this.update(value, { delivery: "chat" });
  }

  // Called inside the same SQLite transaction as the canonical lifecycle append.
  projectWithin(event: LifecycleEvent) {
    if (event.type !== "item.completed" && event.type !== "turn.completed" &&
        event.type !== "turn.failed" && event.type !== "turn.interrupted") return;
    const value = this.get(event.turnId);
    if (!value) {
      if (event.type === "item.completed" && typeof event.payload.result.output === "string") {
        for (const child of this.list(event.threadId)) {
          if (child.parent !== event.turnId || child.attempt !== event.runAttemptId ||
              child.previous || child.delivery !== "pending") continue;
          // A successful lead can still omit a child after a storage failure.
          // Require the exact saved result in the committed parent item.
          const result = child.state === "completed" ? child.answer : child.failure;
          const label = "**" + child.target.harness + " · " + child.target.modelId + "**\n\n";
          if (result && event.payload.result.output.includes(label + result))
            this.update(child, { parentItem: event.itemId, delivery: "parent" });
        }
      }
      return;
    }
    if (value.childAttempt !== event.runAttemptId || value.delivery !== "waiting")
      throw new Error("Invalid review attempt");
    if (event.type === "item.completed") {
      const answer = event.payload.result.output;
      if (typeof answer === "string" && value.receipt) this.update(value, { answer });
      return;
    }
    if (event.type === "turn.completed") {
      if (!value.receipt || !value.answer) throw new Error("Missing review receipt");
      this.update(value, { state: "completed", delivery: "pending" });
      return;
    }
    const uncertain = !value.failure && value.state !== "queued";
    this.update(value, {
      state: uncertain ? "uncertain" : event.type === "turn.interrupted" ? "cancelled" : "failed",
      failure: value.failure ?? (uncertain ? "Launch outcome unknown. No automatic retry." : "Review interrupted before launch."),
      retryable: !uncertain && (value.retryable || value.state === "queued"), delivery: "pending",
    });
  }
}
