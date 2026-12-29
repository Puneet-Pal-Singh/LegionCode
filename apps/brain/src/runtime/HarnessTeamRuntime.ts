import { z } from "zod";
import { DurableObject } from "cloudflare:workers";
import { AppServerOperationError } from "@legioncode/app-server/server";
import { HarnessTeamCommandSchema } from "@repo/platform-protocol";
import type { Env } from "../types/ai";
import { addressSchema, advanceTeam } from "../services/harness/team/TeamQueue";
import { admit, delegationSchema, jobLifetime, openTeamStore, teamReceipt } from "../services/harness/team/TeamStore";

const admission = addressSchema.extend({
  command: HarnessTeamCommandSchema, delegation: delegationSchema.optional(), reviewedBuild: z.literal(true).optional(),
  returnToLead: z.literal(true).optional(),
});
const wake = addressSchema.extend({ expires: z.number() });

// One object per submission. Its ID fences old alarms from subsequent retries
// in the same R2 history. Only the authenticated Worker can call this binding.
export class HarnessTeamRuntime extends DurableObject<Env> {
  async fetch(request: Request): Promise<Response> {
    const { userId, scope, command, delegation, reviewedBuild, returnToLead } = admission.parse(await request.json());
    const bucket = this.env.EDIT_ARTIFACTS;
    if (!bucket || command.type === "stop") return new Response(null, { status: 400 });
    const store = await openTeamStore(bucket, userId, scope);
    const id = this.ctx.id.toString();
    return this.ctx.blockConcurrencyWhile(async () => {
      // Arm first so a crash immediately after the R2 CAS cannot strand work.
      // The alarm cannot observe the gap while admission is in progress.
      await this.ctx.storage.transaction(async tx => {
        await tx.put("wake", { userId, scope, expires: Date.now() + jobLifetime + 5 * 60_000 });
        await tx.setAlarm(Date.now());
      });
      try {
        const entries = await store.update(items => admit(items, command, id, delegation, reviewedBuild, returnToLead));
        return Response.json({ runs: entries.map(teamReceipt) });
      } catch (error) {
        if (error instanceof AppServerOperationError && error.statusCode === 409)
          return new Response(error.message, { status: 409 });
        throw error;
      }
    });
  }

  async alarm() {
    const raw = await this.ctx.storage.get("wake");
    if (!raw) return;
    const { expires, ...address } = wake.parse(raw);
    if (Date.now() < expires) {
      // Install recovery before any remote I/O. A crash cannot repeat a
      // running child, even if its result never reached R2.
      await this.ctx.storage.setAlarm(Date.now() + 90_000);
      const delay = await advanceTeam(this.env, address, this.ctx.id.toString());
      if (delay !== null) {
        await this.ctx.storage.setAlarm(Date.now() + delay);
        return;
      }
    } else {
      // A delayed alarm still owes a durable timeout, even with no reader.
      // Reconcile only, without reauthorizing or launching another batch.
      const bucket = this.env.EDIT_ARTIFACTS;
      if (!bucket) throw new Error("Team storage unavailable.");
      const store = await openTeamStore(bucket, address.userId, address.scope);
      await store.update();
    }
    await this.ctx.storage.transaction(async tx => {
      await tx.deleteAlarm();
      await tx.delete("wake");
    });
  }
}
