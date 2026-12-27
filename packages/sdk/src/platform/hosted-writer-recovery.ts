import { RunAttemptIdSchema, ThreadIdSchema, TurnIdSchema } from "@repo/platform-protocol";
import { z } from "zod";

// Only correlation IDs and a binding to the live placement. No transcript,
// envelope, account identifiers, labels or branch names enter the journal.
const markerSchema = z.object({
  parentSessionId: z.string().uuid(),
  sessionId: z.string().uuid(),
  threadId: ThreadIdSchema,
  turnId: TurnIdSchema,
  runAttemptId: RunAttemptIdSchema,
  binding: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();
export type WriterMarker = z.infer<typeof markerSchema>;

export async function writerBinding(parts: readonly (string | null)[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Await transaction completion before dispatch. add (never put) prevents
// two tabs from replacing each other's identity after simultaneous reads.
function journal<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open("legioncode-hosted-writers", 1);
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore("pending", { keyPath: "sessionId" });
      store.createIndex("parent", "parentSessionId");
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        const tx = db.transaction("pending", mode, { durability: "strict" });
        const request = operation(tx.objectStore("pending"));
        tx.oncomplete = () => resolve(request.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) {
        reject(error);
      } finally {
        db.close();
      }
    };
  });
}

export async function pendingWriters(parentSessionId: string) {
  const rows = await journal("readonly", store => store.index("parent").getAll(parentSessionId, 9));
  return markerSchema.array().max(8).parse(rows);
}

export function rememberWriter(marker: WriterMarker) {
  return journal("readwrite", store => store.add(markerSchema.parse(marker)));
}

export function forgetWriter(sessionId: string) {
  return journal("readwrite", store => store.delete(sessionId));
}
