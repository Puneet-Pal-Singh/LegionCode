import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { DelegationIdSchema, ToolCallIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import type { LocalChildResultBinding } from "./local-child-result-types.js";

const key = z.string().trim().min(1).max(512);
const text = z.string().min(1).max(16384);
const Report = z.object({
  agent_id: DelegationIdSchema, childTurnId: key, name: key,
  reply: z.string().min(1).max(4096), truncated: z.boolean(),
}).strict();

// The first local inbox could leave a pre-acknowledgement report on disk
// after a crash. Only recovery reads that exact shape. New writes require Report.
const InterruptedReport = Report.omit({ childTurnId: true, truncated: true });

function reportBody(body: string, sender: string) {
  const report = Report.parse(JSON.parse(body));
  if (report.agent_id !== sender || report.childTurnId !== sender + "_1")
    throw new Error("Invalid nested report");
  return report;
}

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
// Only bounded final reports survive delivery. Steering retains receipts alone.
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
    if (message.kind === "report") reportBody(text, message.sender);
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

  readReport(target: Target, sender: string) {
    const rows = this.db.prepare(`SELECT id,text,digest,state FROM local_worker_inbox
      WHERE root=? AND child=? AND binding=? AND sender=? AND kind='report' AND text IS NOT NULL LIMIT 2`)
      .all(target.root.turnId, target.child.turnId, target.bindingId, JSON.stringify([target.bindingId, sender, "report"]));
    if (!rows.length) return null;
    const [entry] = z.tuple([z.object({
      id: ToolCallIdSchema, text, digest: z.string(),
      state: z.enum(["pending", "dispatched", "accepted", "uncertain", "cancelled"]),
    })]).parse(rows);
    if (entry.digest !== fingerprint(target, "report", entry.id, entry.text))
      throw new Error("Nested report changed");
    if (entry.state === "cancelled" || entry.state === "uncertain") {
      // The caller verified the matching completion event and sole generation.
      // Never infer truncation or re-enqueue an interrupted report.
      const saved = InterruptedReport.safeParse(JSON.parse(entry.text));
      if (saved.success && saved.data.agent_id === sender) {
        return { childTurnId: sender + "_1", text: saved.data.reply, truncated: null, unconfirmed: true };
      }
    }
    const { childTurnId, reply, truncated } = reportBody(entry.text, sender);
    return { childTurnId, text: reply, truncated, unconfirmed: entry.state !== "accepted" };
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
    if (this.db.prepare(`UPDATE local_worker_inbox SET state='accepted',text=CASE WHEN kind='report' THEN text END
      WHERE binding=? AND claim=? AND state='dispatched'`).run(target.bindingId, claim).changes !== count)
      throw new Error("Stale worker acknowledgement");
  }

  cancel(turnId?: string) {
    this.db.prepare(`UPDATE local_worker_inbox SET text=CASE WHEN kind='report' THEN text END,
      state=CASE state WHEN 'dispatched' THEN 'uncertain' ELSE 'cancelled' END
      WHERE state IN ('pending','dispatched') AND (? IS NULL OR root=? OR child=?)`)
      .run(turnId ?? null, turnId ?? null, turnId ?? null);
  }

  assertComplete(child: string) {
    if (this.db.prepare("SELECT 1 FROM local_worker_inbox WHERE child=? AND state!='accepted'").get(child))
      throw new Error("Worker cannot finish with unconfirmed inbox deliveries");
  }
}
