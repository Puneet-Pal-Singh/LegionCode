import { z } from "zod";
import { DomainError } from "../domain/errors";
import { withTurnAdmissionRepository } from "../services/turn-admissions/TurnAdmissionPersistenceFactory";
import type { Env } from "../types/ai";
import { buildAdmissionPolicy } from "./RunAdmissionPolicy";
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

const SavedReceipt = Receipt.extend({ expiresAt: z.number().int().positive() });

/** Keep the limiter capability separate from runtime identities and public replay. */
export class StartupHandoff {
  constructor(private readonly env: Env, private readonly storage: DurableObjectStorage) {}

  async claim(scope: Claim, lease: RunAdmissionLease | undefined, correlationId: string) {
    const receipt = Receipt.safeParse({ ...lease, claimId: scope.claimId });
    if (!receipt.success || receipt.data.leaseId !== runAdmissionLeaseForAttempt(scope.runAttemptId).leaseId)
      throw new DomainError("RUN_ADMISSION_LEASE_OWNERSHIP_UNKNOWN", "Startup ownership could not be confirmed.", 409, false, correlationId);

    // Protect the generation before opening PG. Locking, UPDATE, mapping
    // and connection failures can all precede the ownership callback.
    const service = new RunAdmissionService(this.env);
    const ttl = buildAdmissionPolicy(scope, this.env).leaseTtlSeconds;
    const protect = () => this.storage.put(this.key(scope), {
      ...receipt.data, expiresAt: Date.now() + ttl * 1_000 + 15 * 60_000,
    });
    try {
      await protect();
    } catch {
      // A failed write (including a lost ACK) ends dispatch. Reuse the same
      // private receipt for wake and attempt settlement even if storage is down.
      const saved = await protect().then(() => true, () => false);
      try {
        return await this.repair(scope, receipt.data, correlationId, true);
      } catch (error) {
        if (!saved && !(error instanceof DomainError && error.code === "RUN_STARTUP_OWNERSHIP_LOST"))
          await protect();
        throw error;
      }
    }

    let transferring = false;
    try {
      const result = await withTurnAdmissionRepository(this.env, repository =>
        repository.claimExecution(scope, async () => {
          transferring = true;
          await service.claimAttempt(scope.runAttemptId, receipt.data, scope.claimId, correlationId);
        }),
      );
      // Stop may have closed the row since the initial pending read. Leave
      // the receipt for locked disposal instead of assuming runtime cleanup.
      if (result.status !== "settled" && result.status !== "recovery_required")
        await this.forget(scope);
      return result;
    } catch {
      const result = await this.repair(scope, receipt.data, correlationId);
      // A failure before our callback cannot adopt an earlier execution.
      if (!transferring && result.status === "committed")
        return { status: "already_claimed" as const, admission: result.admission };
      return result;
    }
  }

  /** A terminal projection alone says nothing about a private grant. Only
   * unclaimed SQL rows permit rollback disposal. A committed claim keeps its
   * physical owner even when the terminal projection is already visible. */
  async retireClosed(scope: Claim): Promise<boolean> {
    try {
      const raw = await this.storage.get(this.key(scope));
      if (raw === undefined) return true;
      const saved = SavedReceipt.safeParse(raw);
      if (!saved.success || saved.data.expiresAt <= Date.now()) return this.forget(scope);
      if (saved.data.claimId !== scope.claimId ||
          saved.data.leaseId !== runAdmissionLeaseForAttempt(scope.runAttemptId).leaseId) return false;

      const result = await withTurnAdmissionRepository(this.env, repository =>
        repository.claimExecution({ ...scope, purpose: "retire_handoff" }, async state => {
          if (state !== "pending") throw new Error("Expected an unclaimed handoff");
          await new RunAdmissionLimiterClient(this.env).reconcileHandoff(
            saved.data, scope.claimId, state, crypto.randomUUID(),
          );
        }),
      );
      if (result.status !== "settled" && result.status !== "recovery_required") return false;
      return this.forget(scope);
    } catch {
      // Neither Stop nor replay depends on limiter availability. Keep the
      // receipt and planned claim together so a later wake can retry.
      console.warn("[run/admission] Closed handoff cleanup remains unresolved");
      return false;
    }
  }

  async reconcilePending(scope: Claim) {
    const raw = await this.storage.get(this.key(scope));
    if (raw === undefined) return;
    const saved = SavedReceipt.safeParse(raw);
    if (!saved.success || saved.data.expiresAt <= Date.now() ||
        saved.data.claimId !== scope.claimId ||
        saved.data.leaseId !== runAdmissionLeaseForAttempt(scope.runAttemptId).leaseId) {
      await this.forget(scope);
      return;
    }
    return this.repair(scope, saved.data, crypto.randomUUID());
  }

  async rollback(scope: Claim, lease: RunAdmissionLease, correlationId: string,
    purpose: "reconcile_handoff" | "retire_handoff") {
    const receipt = Receipt.parse({ ...lease, claimId: scope.claimId });
    if (receipt.leaseId !== runAdmissionLeaseForAttempt(scope.runAttemptId).leaseId)
      throw new DomainError("RUN_ADMISSION_LEASE_OWNERSHIP_UNKNOWN", "Startup ownership could not be confirmed.", 409, false, correlationId);
    return this.repair(scope, receipt, correlationId, true, purpose);
  }

  private async repair(scope: Claim, receipt: z.infer<typeof Receipt>, correlationId: string, settlementOnly = false,
    externalPurpose?: "reconcile_handoff" | "retire_handoff") {
    const limiter = new RunAdmissionLimiterClient(this.env);
    const reconcile = async () => {
      let disposed = false;
      const result = await withTurnAdmissionRepository(this.env, repository =>
        repository.claimExecution({ ...scope, purpose: externalPurpose ?? "reconcile_handoff" }, async state => {
          // Once disposal was attempted, a matching running SQL claim can
          // only be adopted for settlement with the exact disposal proof.
          const check = state === "committed" && settlementOnly ? "disposed" : state;
          if (state === "pending") settlementOnly = true;
          await limiter.reconcileHandoff(receipt, scope.claimId, check, correlationId);
          disposed = check === "disposed";
        }),
      );
      return disposed && result.status === "committed"
        ? { status: "rolled_back" as const, admission: result.admission }
        : result;
    };
    try {
      // A lost disposal ACK or a failed settlement transaction is safe to
      // read back under a new lock. Further transient failures defer to wake.
      const result = await reconcile().catch(error => {
        if (error instanceof DomainError && !error.retryable) throw error;
        return reconcile();
      });
      if (!externalPurpose) await this.forget(scope);
      return result;
    } catch (error) {
      if (!externalPurpose && error instanceof DomainError && error.code === "RUN_STARTUP_OWNERSHIP_LOST")
        await this.forget(scope);
      throw error;
    }
  }

  private key(scope: Pick<Claim, "turnId">) {
    return `startup-handoff:${scope.turnId}`;
  }

  private async forget(scope: Pick<Claim, "turnId">): Promise<boolean> {
    // A cleanup failure must never cause another execution claim. Keep the
    // terminal marker for a later sweep if storage did not confirm deletion.
    try {
      await this.storage.delete(this.key(scope));
      return true;
    } catch {
      console.warn("[run/admission] Startup receipt cleanup remains unresolved");
      return false;
    }
  }
}
