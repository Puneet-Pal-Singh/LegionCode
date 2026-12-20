import { RunIdSchema, StartQueuedThreadInputCommandSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { DomainError } from "../../domain/errors";
import { RUN_ADMISSION_BUCKETS } from "../../runtime/RunAdmissionPolicy";

const storageKey = "thread-input:capacity";
const maxAttempts = 3;
const maxAgeMs = 60 * 60 * 1000;

// The completed run's DO owns a single wakeup. Never persist the prompt,
// authorization headers, repository URL or provider configuration here.
const WakeupSchema = z.object({
  completedRunId: RunIdSchema,
  userId: z.string().min(1),
  sessionId: z.string().min(1),
  command: StartQueuedThreadInputCommandSchema,
  repositoryFingerprint: z.string().length(64),
  attempt: z.number().int().min(1).max(maxAttempts),
  dueAt: z.number().int().positive(),
  expiresAt: z.number().int().positive(),
}).strict();

export type DeferredQueueStart = z.infer<typeof WakeupSchema>;

export class QueueCapacityWakeup {
  constructor(private readonly storage: DurableObjectStorage) {}

  async schedule(
    error: unknown,
    runAttemptId: string,
    target: Omit<z.input<typeof WakeupSchema>, "attempt" | "dueAt" | "expiresAt">,
    previous?: DeferredQueueStart,
  ): Promise<boolean> {
    if (!(error instanceof DomainError) || error.code !== "RUN_CAPACITY_EXHAUSTED" ||
        error.metadata?.blockedBucket !== RUN_ADMISSION_BUCKETS.cloudflareSandbox ||
        error.metadata.runAttemptId !== runAttemptId) return false;
    const seconds = error.metadata.retryAfterSeconds;
    if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds < 0) return false;
    const now = Date.now();
    const attempt = (previous?.attempt ?? 0) + 1;
    const expiresAt = previous?.expiresAt ?? now + maxAgeMs;
    const dueAt = now + Math.max(seconds, 15 * 2 ** (attempt - 1)) * 1000;
    if (attempt > maxAttempts || dueAt >= expiresAt) return false;
    const wakeup = WakeupSchema.parse({ ...target, attempt, dueAt, expiresAt });
    await this.storage.transaction(async tx => {
      await tx.put(storageKey, wakeup);
      await tx.setAlarm(dueAt);
    });
    return true;
  }

  // Consume before any external I/O. A duplicate alarm or a crash after
  // admission must not dispatch an uncertain attempt again.
  async take(): Promise<DeferredQueueStart | undefined> {
    return this.storage.transaction(async tx => {
      const value = await tx.get(storageKey);
      if (!value) return;
      const wakeup = WakeupSchema.safeParse(value);
      const now = Date.now();
      if (wakeup.success && wakeup.data.dueAt > now) {
        await tx.setAlarm(wakeup.data.dueAt);
        return;
      }
      await tx.delete(storageKey);
      if (wakeup.success && wakeup.data.expiresAt > now) return wakeup.data;
    });
  }
}
