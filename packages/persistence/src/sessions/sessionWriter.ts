import { HostedWriterSchema, type HostedWriter } from "@repo/platform-protocol";
import type { EnsureTranscriptSessionInput, SessionRecord } from "./types.js";

export const MAX_SESSION_WRITERS = 8;

export class SessionWriterConflictError extends Error {
  constructor() {
    super("Writer session conflicts with the selected project or conversation.");
  }
}

export function validateWriter(input: EnsureTranscriptSessionInput): HostedWriter {
  const parsed = HostedWriterSchema.safeParse(input.writer);
  if (!parsed.success || !input.workspaceId || !input.repository ||
      input.sessionId.toLowerCase() === parsed.data.parentSessionId.toLowerCase() ||
      input.mode !== "build" || input.activeRunId != null || input.threadId != null ||
      (input.taskId != null && input.taskId !== input.sessionId) ||
      (input.status != null && input.status !== "idle")) {
    throw new SessionWriterConflictError();
  }
  return { ...parsed.data, parentSessionId: parsed.data.parentSessionId.toLowerCase() };
}

export function assertWriterRetry(
  input: EnsureTranscriptSessionInput,
  writer: HostedWriter,
  existing: SessionRecord,
): void {
  const saved = existing.writer;
  if (!saved || existing.archivedAt || existing.userId !== input.userId ||
      existing.taskId !== existing.id || existing.workspaceId !== input.workspaceId ||
      existing.repository !== input.repository || saved.parentSessionId !== writer.parentSessionId ||
      saved.label !== writer.label || JSON.stringify(saved.target) !== JSON.stringify(writer.target)) {
    throw new SessionWriterConflictError();
  }
}
