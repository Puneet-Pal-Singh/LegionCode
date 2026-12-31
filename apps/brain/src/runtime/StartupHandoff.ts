import { z } from "zod";
import { DomainError } from "../domain/errors";
import { withTurnAdmissionRepository } from "../services/turn-admissions/TurnAdmissionPersistenceFactory";
import type { Env } from "../types/ai";
import { RunAdmissionService, type RunAdmissionExecutionScope } from "./RunAdmissionService";
import {
  RunAdmissionLimiterClient, runAdmissionLeaseForAttempt, type RunAdmissionLease,
} from "./RunAdmissionLimiterClient";

type Claim = RunAdmissionExecutionScope & { claimId: string };
const Receipt = z.object({
  claimId: z.string().uuid(),
  leaseId: z.string().min(1),
  generation: z.string().min(1).max(256),
  created: z.literal(true),
}).strict();

/** Keep the limiter capability separate from runtime identities and public replay. */
export class StartupHandoff {
  constructor(private readonly env: Env, private readonly storage: DurableObjectStorage) {}

  async claim(scope: Claim, lease: RunAdmissionLease | undefined, correlationId: string) {
    const receipt = Receipt.safeParse({ ...lease, claimId: scope.claimId });
    if (!receipt.success || receipt.data.leaseId !== runAdmissionLeaseForAttempt(scope.runAttemptId).leaseId)
      throw new DomainError("RUN_ADMISSION_LEASE_OWNERSHIP_UNKNOWN", "Startup ownership could not be confirmed.", 409, false, correlationId);

    let attempted = false;
    try {
      const result = await withTurnAdmissionRepository(this.env, repository =>
        repository.claimExecution(scope, async () => {
          // SQL has locked and verified the full tuple. Retain the generation
          // before the limiter can accept a transfer whose ACK may be lost.
          attempted = true;
          await this.storage.put(this.key(scope), receipt.data);
          await new RunAdmissionService(this.env).claimAttempt(
            scope.runAttemptId, receipt.data, scope.claimId, correlationId,
          );
        }),
      );
      if (attempted) await this.forget(scope);
      return result;
    } catch (error) {
      if (!attempted) throw error;
      // Only this invocation has not yet exposed resources or acknowledged
      // execution. Reopen PG so the first transaction must finish before repair.
      return this.repair(scope, receipt.data, correlationId);
    }
  }

  async reconcilePending(scope: Claim) {
    const saved = Receipt.safeParse(await this.storage.get(this.key(scope)));
    if (!saved.success || saved.data.claimId !== scope.claimId ||
        saved.data.leaseId !== runAdmissionLeaseForAttempt(scope.runAttemptId).leaseId) return;
    return this.repair(scope, saved.data, crypto.randomUUID());
  }

  private async repair(scope: Claim, receipt: z.infer<typeof Receipt>, correlationId: string) {
    const result = await withTurnAdmissionRepository(this.env, repository =>
      repository.claimExecution({ ...scope, purpose: "reconcile_handoff" }, state =>
        new RunAdmissionLimiterClient(this.env).reconcileHandoff(receipt, scope.claimId, state, correlationId),
      ),
    );
    await this.forget(scope);
    return result;
  }

  private key(scope: Claim) {
    return `startup-handoff:${scope.turnId}`;
  }

  private async forget(scope: Claim) {
    // An acknowledged SQL claim must never be retried because cleanup failed.
    await this.storage.delete(this.key(scope)).catch(() =>
      console.warn("[run/admission] Startup receipt cleanup remains unresolved"),
    );
  }
}
