import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { DelegationIdSchema, ToolCallIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import type { LocalChildResultBinding } from "./local-child-result-types.js";

const key = z.string().trim().min(1).max(512);
const text = z.string().min(1).max(16384);
const Message = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("parent"), id: ToolCallIdSchema, text: z.string().trim().min(1).max(2048) }).strict(),
  z.object({ kind: z.literal("peer"), id: key, sender: DelegationIdSchema, text }).strict(),
  z.object({ kind: z.literal("report"), id: ToolCallIdSchema, sender: DelegationIdSchema, text }).strict(),
]);
type Message = z.infer<typeof Message>;
type Target = LocalChildResultBinding;
function fingerprint(target: Target, kind: string, id: string, text: string) {
  return createHash("sha256").update(JSON.stringify([target.bindingId, kind, id, text])).digest("hex");
}
const Batch = z.array(z.object({
  sequence: z.number().int().positive().safe(), kind: z.enum(["parent", "peer", "report"]),
  id: key, text, digest: z.string().length(64),
})).max(6);

// Only LocalChildResults calls these operations, inside its exclusive writer.
// Keep terminal receipts for deduplication without retaining the payload.
export class LocalWorkerInbox {
  constructor(private readonly db: Database.Database) {}

  initialize() {
    this.db.exec(`CREATE TABLE IF NOT EXISTS local_worker_inbox (
      sequence INTEGER PRIMARY KEY, root TEXT NOT NULL, child TEXT NOT NULL, binding TEXT NOT NULL,
      sender TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, digest TEXT NOT NULL, text TEXT,
      state TEXT NOT NULL, claim TEXT, UNIQUE(root,sender,id)
    );
    CREATE INDEX IF NOT EXISTS local_worker_recipient ON local_worker_inbox(child,state);`);
    // Exclusive reopen means no old supervisor can confirm a dispatch.
    this.cancel();
  }

  enqueue(target: Target, value: Message, source: string) {
    const message = Message.parse(value);
    const { kind, id, text } = message;
    const root = target.root.turnId;
    const child = target.child.turnId;
    const digest = fingerprint(target, kind, id, text);
    const prior = this.db.prepare(`SELECT digest,state FROM local_worker_inbox
      WHERE root=? AND sender=? AND id=?`).get(root, source, id) as { digest: string; state: string } | undefined;
    if (prior) return prior.digest === digest && ["pending", "dispatched", "accepted"].includes(prior.state)
      ? "duplicate" : "rejected";
    const counts = this.db.prepare(`SELECT count(*) AS total,
      count(*) FILTER (WHERE state IN ('pending','dispatched') AND (kind='report')=?) AS outstanding
      FROM local_worker_inbox WHERE child=?`).get(Number(kind === "report"), child) as { total: number; outstanding: number };
    if (counts.total >= (kind === "report" ? 128 : 126) || counts.outstanding >= (kind === "report" ? 2 : 4))
      return "rejected";
    this.db.prepare(`INSERT INTO local_worker_inbox(root,child,binding,sender,id,kind,digest,text,state)
      VALUES (?,?,?,?,?,?,?,?,'pending')`).run(root, child, target.bindingId, source, id, kind, digest, text);
    return "queued";
  }

  pending(target: Target) {
    const rows = this.db.prepare(`SELECT sequence,kind,id,text,digest FROM local_worker_inbox
      WHERE child=? AND binding=? AND state='pending' ORDER BY sequence`).all(target.child.turnId, target.bindingId);
    const entries = Batch.parse(rows);
    for (const { kind, id, text, digest } of entries) {
      if (digest !== fingerprint(target, kind, id, text)) throw new Error("Worker inbox entry changed");
    }
    return entries;
  }

  dispatch(target: Target, batch: z.infer<typeof Batch>) {
    const claim = randomUUID();
    const update = this.db.prepare(`UPDATE local_worker_inbox SET state='dispatched',claim=?
      WHERE binding=? AND sequence=? AND digest=? AND state='pending'`);
    for (const { sequence, digest } of batch) {
      if (update.run(claim, target.bindingId, sequence, digest).changes !== 1)
        throw new Error("Stale worker dispatch");
    }
    return claim;
  }

  accept(target: Target, claim: string, count: number) {
    if (this.db.prepare(`UPDATE local_worker_inbox SET state='accepted',text=NULL
      WHERE binding=? AND claim=? AND state='dispatched'`).run(target.bindingId, claim).changes !== count)
      throw new Error("Stale worker acknowledgement");
  }

  cancel(turnId?: string) {
    this.db.prepare(`UPDATE local_worker_inbox SET text=NULL,
      state=CASE state WHEN 'dispatched' THEN 'uncertain' ELSE 'cancelled' END
      WHERE state IN ('pending','dispatched') AND (? IS NULL OR root=? OR child=?)`)
      .run(turnId ?? null, turnId ?? null, turnId ?? null);
  }

  assertComplete(child: string) {
    if (this.db.prepare("SELECT 1 FROM local_worker_inbox WHERE child=? AND state!='accepted'").get(child))
      throw new Error("Worker cannot finish with unconfirmed inbox deliveries");
  }
}
