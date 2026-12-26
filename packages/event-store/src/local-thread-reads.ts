import type Database from "better-sqlite3";
import type { LocalTurnAdmissions } from "./local-turn-admissions.js";
import type { LocalThreadRuntimeScope, LocalThreadRuntimeSummary } from "./local-thread-runtime-summary.js";

type Entry = LocalThreadRuntimeScope & {
  summary?: LocalThreadRuntimeSummary | null;
  activity?: ReturnType<LocalTurnAdmissions["readThreadActivity"]>;
};

// The exclusive SQLite owner invalidates a thread at its only event insertion
// point. Store just the derived facts, never admissions, prompts or event rows.
export class LocalThreadReads {
  private readonly entries = new Map<string, Entry>();

  constructor(
    private readonly database: Database.Database,
    private readonly admissions: LocalTurnAdmissions,
  ) {}

  invalidate(threadId: string): void {
    this.entries.delete(threadId);
  }

  summary(scope: LocalThreadRuntimeScope) {
    if (this.database.inTransaction) return this.admissions.readThreadSummary(scope);
    const entry = this.entry(scope);
    if (entry.summary === undefined) entry.summary = this.admissions.readThreadSummary(scope);
    return structuredClone(entry.summary);
  }

  activity(scope: LocalThreadRuntimeScope) {
    if (this.database.inTransaction) return this.admissions.readThreadActivity(scope);
    const entry = this.entry(scope);
    if (!("activity" in entry)) entry.activity = this.admissions.readThreadActivity(scope);
    return structuredClone(entry.activity);
  }

  private entry({ threadId, userId, workspaceId }: LocalThreadRuntimeScope): Entry {
    const previous = this.entries.get(threadId);
    const entry = previous && previous.userId === userId && previous.workspaceId === workspaceId
      ? previous : { threadId, userId, workspaceId };
    this.entries.delete(threadId);
    if (this.entries.size >= 256) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
    this.entries.set(threadId, entry);
    return entry;
  }
}
