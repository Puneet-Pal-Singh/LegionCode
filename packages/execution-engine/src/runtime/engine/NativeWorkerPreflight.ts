import { LocalSubagentAssignmentSchema } from "@repo/platform-protocol";
import type { z } from "zod";
import { replyTokens, type WorkerLimits } from "./WorkerGrants.js";
import type { ILLMGateway } from "../llm/types.js";
import { isPrivateWorkerHistory } from "./WorkerHistory.js";
import { workerProviderCapabilities, type WorkerCatalog, type WorkerCapabilities, type WorkerDecision, type WorkerRoute } from "./WorkerProviderCapabilities.js";

// Share these fields with strict spawn schemas. Only the caller supplies the
// admission, never the tool, repository, previous worker or conversation.
export const workerOptions = LocalSubagentAssignmentSchema.pick({
  model: true, reasoning_effort: true, context: true, role: true, owned_paths: true, verification: true,
}).partial({ role: true });

export type WorkerOptions = z.input<typeof workerOptions>;

export interface WorkerAdmission {
  readonly catalog: WorkerCatalog;
  readonly shareParentHistory?: boolean;
  /** Private, filtered excerpts from the host's current-turn consent check. */
  readonly workerHistory?: string;
}

export type WorkerAccess =
  | { kind: "evidence" }
  | {
      kind: "workspace";
      source: boolean;
      privateCheckout: boolean;
      reviewedEdits: boolean;
      commands: "none" | "isolated" | "verification";
      nested?: boolean;
      continuing?: boolean;
    };

// One gateway per authenticated attempt. A local child reuses the gateway,
// but never receives its parent's consent or private excerpts.
type Gateway = Pick<ILLMGateway, "generateText">;
const admissions = new WeakMap<Gateway, WorkerAdmission>();

export function bindWorkerAdmission(gateway: Gateway, admission: WorkerAdmission) {
  if (admissions.has(gateway)) throw new Error("Duplicate worker admission");
  admissions.set(gateway, admission);
}

export function workerAdmissionFor(gateway: Gateway, nested: boolean) {
  const admission = admissions.get(gateway);
  return admission && nested ? { catalog: admission.catalog } : admission;
}

function admittedHistory(access: WorkerAccess, admission?: WorkerAdmission) {
  if (access.kind === "workspace" && !access.nested && !access.continuing &&
      admission?.shareParentHistory === true && isPrivateWorkerHistory(admission.workerHistory))
    return admission.workerHistory;
}

// A replacement requires a successful read, a separate edit and synthesis.
// Verification is another mediated action, never a free part of an edit.
export function workerGrantIssue(grant: WorkerLimits | undefined, work: "inspection" | "edit" | "verification") {
  if (!grant) return "No worker grant is available for this assignment.";
  const actions = work === "verification" ? 3 : work === "edit" ? 2 : 1;
  if ((grant.max_tools ?? 0) < actions)
    return "Insufficient worker tools for " + work + ". Required " + actions + ", available " + (grant.max_tools ?? 0) + ".";
  if ((grant.max_steps ?? 0) < actions + 1)
    return "Worker " + work + " requires at least " + (actions + 1) + " steps including synthesis.";
  if ((grant.max_output_tokens ?? 0) < (actions + 1) * replyTokens)
    return "Worker " + work + " requires more output capacity including synthesis.";
}

/** Safe for tool descriptions. Never include endpoint, credentials or history. */
export function workerOffer(parent: WorkerRoute, access: WorkerAccess, admission?: WorkerAdmission):
  WorkerDecision<WorkerCapabilities & {
    readonly edits: boolean;
    readonly commands: Extract<WorkerAccess, { kind: "workspace" }>["commands"];
    readonly history: boolean;
  }> {
  const provider = workerProviderCapabilities(parent, admission?.catalog);
  if ("error" in provider) return provider;
  if (access.kind === "workspace") {
    if (!provider.workspace) return { error: "The selected model cannot use workspace tools." } as const;
    if (!access.source) return { error: "Worker access to project sources is unavailable." } as const;
    if (!access.privateCheckout) return { error: "A private worker checkout is unavailable." } as const;
  }
  const edits = access.kind === "workspace" && access.reviewedEdits;
  return {
    ...provider, edits,
    commands: access.kind === "workspace" && edits && !access.nested ? access.commands : "none",
    history: Boolean(admittedHistory(access, admission)),
  } as const;
}

/** Pass only workerOptions fields from the parsed assignment. Ownership,
 * capacity, command permissions and continuation claims stay with their hosts. */
export function preflightWorker(parent: WorkerRoute, access: WorkerAccess,
  input: WorkerOptions, admission?: WorkerAdmission): WorkerDecision<{
    readonly role: WorkerOptions["role"];
    readonly reasoningEffort: WorkerRoute["reasoningEffort"];
    readonly history: string | undefined;
  }> {
  const offer = workerOffer(parent, access, admission);
  if ("error" in offer) return offer;
  const parsed = workerOptions.safeParse(input);
  if (!parsed.success) return { error: "Invalid worker role, scope, context, model or effort." } as const;
  const { model, reasoning_effort, context, role, owned_paths, verification } = parsed.data;
  if (model !== undefined && model !== offer.model)
    return { error: "Workers must use the selected parent model on the same account." } as const;
  if (reasoning_effort !== undefined && !offer.efforts.includes(reasoning_effort))
    return { error: "Requested reasoning effort is not approved for this worker model and transport." } as const;
  if (context === "history" && !offer.history)
    return { error: "No admitted parent excerpts are available for this assignment." } as const;
  if (access.kind === "evidence" && role !== undefined)
    return { error: "Evidence reviews cannot take a workspace role." } as const;
  if (role === "worker") {
    if (!offer.edits) return { error: "Reviewed edits are unavailable under the current worker permissions or budget." } as const;
    if (!owned_paths) return { error: "Implementation requires explicit owned source paths." } as const;
    if (verification && access.kind === "workspace" && access.nested)
      return { error: "Nested workers cannot run verification commands." } as const;
    if (verification && offer.commands !== "verification")
      return { error: "Private script verification is unavailable for this worker." } as const;
  } else if (owned_paths || verification) {
    return { error: "Only implementation workers can own paths or request verification." } as const;
  }
  return {
    role, reasoningEffort: reasoning_effort ?? offer.reasoningEffort,
    history: context === "history" ? admittedHistory(access, admission) : undefined,
  } as const;
}
