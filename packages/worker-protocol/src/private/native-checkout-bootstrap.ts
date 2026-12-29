import { CloudFilesystemSnapshotSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { NativeSandboxPhysicalBindingSchema } from "./native-sandbox-binding.js";
import { ExecutionDomainDigestSchema } from "./execution-domain.js";

export const NATIVE_CHECKOUT_PREFLIGHT_PATH = "/api/v1/native-checkout/preflight";
export const NATIVE_CHECKOUT_PREFLIGHT_HEADER = "X-LegionCode-Native-Deployment-Preflight";
export const NATIVE_CHECKOUT_PREFLIGHT_VERSION = "1";
export const CLOUD_AUTHORITY_QUERY = "authority";
export const WORKSPACE_ONLY_PREFLIGHT_VERSION = "workspace-v1";
export const WORKSPACE_CHECK_HEADER = "X-LegionCode-Workspace-Checks";

const sha = ExecutionDomainDigestSchema;
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,256}$/);
const artifactId = z.string().regex(/^artifacts\/[A-Za-z0-9_.:-]+\/[A-Za-z0-9_.:-]+$/).max(1024);
const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const physical = z.object({ device: z.string().regex(/^[0-9]{1,20}$/), inode: z.string().regex(/^[1-9][0-9]{0,19}$/) }).strict();
export const NativeCheckoutBootstrapIntentSchema = z.object({
  version: z.literal(1), checkoutId: id, snapshotId: id,
  // Only immutable archive metadata enters the witness. Never persist
  // startup instructions, access settings or credentials in a receipt.
  prepared: CloudFilesystemSnapshotSchema.pick({
    id: true, sha256: true, size: true, repositories: true,
  }).optional(),
  repositoryUrl: z.string().url().max(2048).refine(value => {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  }),
  authorizedCommitId: objectId, authorizedTreeId: objectId,
  workingBranch: z.string().regex(/^task\/[A-Za-z0-9_.-]+$/),
  root: z.string().regex(/^\/home\/sandbox\/checkouts\/[A-Za-z0-9_.-]+$/),
}).strict().superRefine((value, context) => {
  if (value.prepared) {
    const repos = value.prepared.repositories;
    const urls = repos.map(repo => `https://github.com/${repo.owner}/${repo.name}`.toLowerCase());
    if (new Set(urls).size !== repos.length || new Set(repos.map(repo => repo.id)).size !== repos.length ||
        value.repositoryUrl.toLowerCase() !== urls[0] || value.authorizedCommitId !== repos[0]?.commit ||
        value.authorizedTreeId !== repos[0]?.tree)
      context.addIssue({ code: "custom", message: "Prepared filesystem differs from the authorized source" });
  }
  if (value.root !== `/home/sandbox/checkouts/${value.checkoutId}` || value.workingBranch !== `task/${value.checkoutId}`)
    context.addIssue({ code: "custom", message: "Checkout bootstrap paths do not match its owner" });
});
export type NativeCheckoutBootstrapIntent = z.infer<typeof NativeCheckoutBootstrapIntentSchema>;
export const NativeBootstrapBindingSchema = z.object({
  executionDomainDigest: sha, sessionId: id, leaseId: id, sandboxId: id,
  generation: z.number().int().nonnegative().safe(), workspaceId: id, runId: id,
  threadId: id, turnId: id, runAttemptId: id, taskId: id, nonce: sha,
}).strict();
export const NativeBootstrapObservationSchema = z.object({
  binding: NativeBootstrapBindingSchema, root: physical, sandboxBootId: z.string().uuid(),
  helperSha256: sha, kernelRelease: z.string().min(1).max(256),
}).strict();
export const NativeBootstrapWitnessSchema = z.object({
  version: z.literal(2), binding: NativeBootstrapBindingSchema,
  workspaceRoot: physical, sandboxBootId: z.string().uuid(), metadataIdentity: z.string().regex(/^linux-git-metadata-v1:[a-f0-9]{64}$/),
  storageRoot: physical, key: z.string().regex(/^bootstrap-[a-f0-9]{64}\.json$/), file: physical,
  bytes: z.number().int().positive().max(200_000), sha256: sha, materializationSha256: sha,
}).strict();
export const NativeCheckoutBootstrapReceiptSchema = z.object({
  version: z.literal(2), physicalBinding: NativeSandboxPhysicalBindingSchema, intent: NativeCheckoutBootstrapIntentSchema,
  observation: NativeBootstrapObservationSchema,
  metadataIdentity: z.string().regex(/^linux-git-metadata-v1:[a-f0-9]{64}$/),
  head: objectId, tree: objectId, branch: z.string().regex(/^task\/[A-Za-z0-9_.-]+$/),
  witness: NativeBootstrapWitnessSchema,
  git: z.array(z.object({ commandSha256: sha, originalTransportSettled: z.literal(true) }).strict()).min(1).max(64),
  // This receipt is emitted only after all original Git/helper transports drain.
  originalTransportSettled: z.literal(true),
}).strict().superRefine((value, context) => {
  const observed = value.observation, witness = value.witness;
  if (witness.key !== `bootstrap-${observed.binding.nonce}.json` || JSON.stringify(witness.binding) !== JSON.stringify(observed.binding) ||
    witness.workspaceRoot.device !== observed.root.device || witness.workspaceRoot.inode !== observed.root.inode ||
    witness.sandboxBootId !== observed.sandboxBootId || witness.metadataIdentity !== value.metadataIdentity ||
    value.head !== value.intent.authorizedCommitId || value.tree !== value.intent.authorizedTreeId || value.branch !== value.intent.workingBranch)
    context.addIssue({ code: "custom", message: "Bootstrap witness does not match original materialization" });
});
export type NativeCheckoutBootstrapReceipt = z.infer<typeof NativeCheckoutBootstrapReceiptSchema>;

/** Physical materialization is not image/platform qualification. Only the
 * existing physical owner's trusted image/platform producer may attach this
 * evidence; request metadata, expected pins and operator receipts cannot do so. */
export const NativeCheckoutReadyEvidenceSchema = z.object({
  bootstrap: NativeCheckoutBootstrapReceiptSchema,
  artifact: z.object({ id: artifactId, sha256: sha, size: z.number().int().positive().safe() }).strict(),
  runtime: z.object({
    imageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/), helperSha256: sha, policySha256: sha,
    physicalBinding: NativeSandboxPhysicalBindingSchema,
    binding: NativeBootstrapBindingSchema, commandBinding: NativeBootstrapBindingSchema,
    resourceArtifactId: artifactId, resourceSha256: sha, commandArtifactId: artifactId, commandSha256: sha,
    sandboxBootId: z.string().uuid(), kernelRelease: z.string().min(1).max(256),
    executionDomainDigest: sha, sessionId: id, leaseId: id, sandboxId: id,
    generation: z.number().int().nonnegative().safe(),
    // Immutable evidence from the physical authority, not a qualification flag.
    receiptArtifactId: artifactId, receiptSha256: sha,
    root: physical, metadataIdentity: z.string().regex(/^linux-git-metadata-v1:[a-f0-9]{64}$/),
    namespace: z.object({ device: z.string().regex(/^[0-9]{1,20}$/), inode: z.string().regex(/^[1-9][0-9]{0,19}$/),
      initHostPid: z.number().int().positive().safe() }).strict(),
    cgroup: physical,
    limits: z.object({ memoryBytes: z.literal(536870912), pids: z.literal(128),
      cpuQuotaMicros: z.literal(100000), cpuPeriodMicros: z.literal(100000) }).strict(),
  }).strict(),
}).strict();
export type NativeCheckoutReadyEvidence = z.infer<typeof NativeCheckoutReadyEvidenceSchema>;

/** Private fixed ref observation from the qualified original. A writer must
 * compare its expected old tip again while it owns the ref mutation. */
export const NativeCheckoutGitIdentitySchema = z.object({
  version: z.literal(1),
  binding: NativeBootstrapBindingSchema,
  root: physical,
  sandboxBootId: z.string().uuid(),
  metadataIdentity: NativeCheckoutBootstrapReceiptSchema.innerType().shape.metadataIdentity,
  branch: NativeCheckoutBootstrapIntentSchema.innerType().shape.workingBranch,
  tipSha: objectId.refine((value) => !/^0+$/u.test(value)),
}).strict();
export type NativeCheckoutGitIdentity = z.infer<typeof NativeCheckoutGitIdentitySchema>;

export const NativeCheckoutGitSnapshotDispatchSchema = z.object({
  operationId: z.string().uuid(),
  phase: z.enum(["start", "terminal"]),
}).strict();
export type NativeCheckoutGitSnapshotDispatch = z.infer<typeof NativeCheckoutGitSnapshotDispatchSchema>;

export const NATIVE_CHECKOUT_SNAPSHOT_PATH = "/api/v1/session/native-checkout-snapshot";
export const NativeCheckoutSnapshotOperationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("capture"), dispatch: NativeCheckoutGitSnapshotDispatchSchema }).strict(),
  z.object({ kind: z.literal("diff"), operationId: z.string().uuid() }).strict(),
  z.object({ kind: z.literal("stop"), operationId: z.string().uuid() }).strict(),
]);
export type NativeCheckoutSnapshotOperation = z.infer<typeof NativeCheckoutSnapshotOperationSchema>;

/** Evidence from the same physical checkout after the original capture closes. */
export const NativeCheckoutGitSnapshotReceiptSchema = NativeCheckoutGitSnapshotDispatchSchema.extend({
  version: z.literal(1),
  binding: NativeBootstrapBindingSchema,
  checkoutId: id,
  headSha: objectId,
  treeSha: objectId,
  originalTransportSettled: z.literal(true),
}).strict().superRefine((value, context) => {
  if (value.headSha.length !== value.treeSha.length || /^0+$/u.test(value.headSha) || /^0+$/u.test(value.treeSha))
    context.addIssue({ code: "custom", message: "A checkout snapshot requires exact Git objects" });
});
export type NativeCheckoutGitSnapshotReceipt = z.infer<typeof NativeCheckoutGitSnapshotReceiptSchema>;

export const NativeCheckoutSnapshotResultSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("capture"), receipt: NativeCheckoutGitSnapshotReceiptSchema }).strict(),
  z.object({
    kind: z.literal("diff"),
    diff: z.object({
      files: z.array(z.object({
        path: z.string().min(1),
        previousPath: z.string().min(1).nullable(),
        status: z.enum(["added", "copied", "deleted", "modified", "renamed", "type_changed", "unmerged", "untracked"]),
        additions: z.number().int().nonnegative(),
        deletions: z.number().int().nonnegative(),
      }).strict()),
      patch: z.string().max(5_000_000),
    }).strict(),
  }).strict(),
  z.object({ kind: z.literal("stop"), state: z.enum(["closed", "pending"]) }).strict(),
]);
export type NativeCheckoutSnapshotResult = z.infer<typeof NativeCheckoutSnapshotResultSchema>;

function isCommitLine(value: string): boolean {
  if (value !== value.trim()) return false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

const commitLine = z.string().min(1).max(512).refine((value) =>
  isCommitLine(value) && !/[<>]/u.test(value));
export const NativeArtifactGitPlanSchema = z.object({
  version: z.literal(1),
  artifactId: z.string().regex(/^art_[a-f0-9]{64}$/u),
  artifactSha256: sha,
  startTree: objectId,
  terminalTree: objectId,
  expectedOld: objectId,
  authorName: commitLine,
  authorEmail: commitLine.refine((value) => /^[^\s@]+@[^\s@]+$/u.test(value)),
  message: z.string().min(1).max(1024).refine(isCommitLine),
}).strict().superRefine((value, context) => {
  if (value.startTree === value.terminalTree ||
      [value.startTree, value.terminalTree, value.expectedOld].some((oid) =>
        oid.length !== value.expectedOld.length || /^0+$/u.test(oid))) {
    context.addIssue({ code: "custom", message: "Publication requires distinct exact Git trees and an expected parent" });
  }
});
export type NativeArtifactGitPlan = z.infer<typeof NativeArtifactGitPlanSchema>;

/** Only the authenticated terminal artifact owner can authorize this plan. */
export const NativeArtifactGitAuthorizationSchema = z.object({
  version: z.literal(1),
  plan: NativeArtifactGitPlanSchema,
  expiresAt: z.number().int().positive().safe(),
  proof: sha,
}).strict();

export type NativeArtifactGitProofPurpose = "commit" | "lookup" | { readonly readPackFor: string };

export function nativeArtifactGitAuthorizationBytes(
  binding: Pick<z.infer<typeof NativeBootstrapBindingSchema>,
    "sessionId" | "leaseId" | "sandboxId" | "generation" | "executionDomainDigest">,
  plan: NativeArtifactGitPlan,
  expiresAt: number,
  purpose: NativeArtifactGitProofPurpose = "commit",
): Uint8Array<ArrayBuffer> {
  const packSha = typeof purpose === "object" ? objectId.parse(purpose.readPackFor) : undefined;
  const domain = packSha ? "legioncode:native-saved-artifact-pack-read:v1"
    : purpose === "lookup" ? "legioncode:native-saved-artifact-git-lookup:v1" : "legioncode:native-saved-artifact-git:v1";
  return new TextEncoder().encode(JSON.stringify([
    domain,
    binding.sessionId, binding.leaseId, binding.sandboxId, binding.generation, binding.executionDomainDigest,
    NativeArtifactGitPlanSchema.parse(plan),
    ...(packSha ? [packSha] : []),
    expiresAt,
  ]));
}

export const NativeRetainedArtifactSelectorSchema = z.object({
  artifactId: NativeArtifactGitPlanSchema.innerType().shape.artifactId,
  artifactSha256: sha,
  expectedOld: objectId,
  terminalTree: objectId,
  workingBranch: NativeCheckoutBootstrapIntentSchema.innerType().shape.workingBranch.max(261),
}).strict().superRefine((selector, context) => {
  if (selector.expectedOld.length !== selector.terminalTree.length ||
      /^0+$/u.test(selector.expectedOld) || /^0+$/u.test(selector.terminalTree)) {
    context.addIssue({ code: "custom", message: "A retained artifact requires an exact parent and terminal tree" });
  }
});
export type NativeRetainedArtifactSelector = z.infer<typeof NativeRetainedArtifactSelectorSchema>;

export const NativeRetainedArtifactReadAuthorizationSchema = z.object({
  version: z.literal(1),
  selector: NativeRetainedArtifactSelectorSchema,
  expiresAt: z.number().int().positive().safe(),
  proof: sha,
}).strict();

/** The retained reads use no plan and cannot sign a commit or its operation ID. */
export function nativeRetainedArtifactReadAuthorizationBytes(
  binding: Parameters<typeof nativeArtifactGitAuthorizationBytes>[0],
  input: NativeRetainedArtifactSelector,
  expiresAt: number,
  purpose: "receipt" | { readonly operationId: string; readonly commitSha: string },
): Uint8Array<ArrayBuffer> {
  const selector = NativeRetainedArtifactSelectorSchema.parse(input);
  const pack = purpose === "receipt" ? undefined : {
    operationId: sha.parse(purpose.operationId),
    commitSha: objectId.parse(purpose.commitSha),
  };
  if (pack && (pack.commitSha.length !== selector.expectedOld.length ||
      /^0+$/u.test(pack.commitSha) || pack.commitSha === selector.expectedOld)) {
    throw new Error("A retained pack requires its exact committed object");
  }
  return new TextEncoder().encode(JSON.stringify([
    pack ? "legioncode:native-retained-artifact-pack:v1" : "legioncode:native-retained-artifact-receipt:v1",
    binding.sessionId, binding.leaseId, binding.sandboxId, binding.generation, binding.executionDomainDigest,
    selector,
    ...(pack ? [pack.operationId, pack.commitSha] : []),
    expiresAt,
  ]));
}

const artifactGitStep = { operationId: sha, plan: NativeArtifactGitPlanSchema };
export const MAX_NATIVE_REVIEWED_PACK_BYTES = 8 * 1024 * 1024;
export const NativeReviewedPackReferenceSchema = z.object({
  sha256: sha,
  byteLength: z.number().int().min(32).max(MAX_NATIVE_REVIEWED_PACK_BYTES),
}).strict();
export type NativeReviewedPackReference = z.infer<typeof NativeReviewedPackReferenceSchema>;

/** Consume the bounded original stream completely before accepting its digest. */
export async function readVerifiedNativeReviewedPack(
  body: ReadableStream<Uint8Array> | null,
  reference: NativeReviewedPackReference,
  signal?: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const expected = NativeReviewedPackReferenceSchema.parse(reference);
  if (!body) throw new Error("NATIVE_REVIEWED_PACK_UNAVAILABLE");
  const pack = new Uint8Array(expected.byteLength);
  const reader = body.getReader();
  const abort = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", abort, { once: true });
  let size = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value.byteLength > pack.byteLength - size) throw new Error("NATIVE_REVIEWED_PACK_SIZE_MISMATCH");
      pack.set(chunk.value, size);
      size += chunk.value.byteLength;
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
    reader.releaseLock();
  }
  if (size !== pack.byteLength) throw new Error("NATIVE_REVIEWED_PACK_SIZE_MISMATCH");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", pack));
  const sha256 = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  signal?.throwIfAborted();
  if (sha256 !== expected.sha256) throw new Error("NATIVE_REVIEWED_PACK_DIGEST_MISMATCH");
  return pack;
}

export const NativeArtifactGitDispatchSchema = z.discriminatedUnion("phase", [
  z.object({ ...artifactGitStep, phase: z.literal("candidate") }).strict(),
  z.object({ ...artifactGitStep, phase: z.literal("ref"), candidateSha: objectId, reviewedPack: NativeReviewedPackReferenceSchema.optional() }).strict(),
]);
export type NativeArtifactGitDispatch = z.infer<typeof NativeArtifactGitDispatchSchema>;

export const NativeArtifactGitPreRefClosureSchema = z.object({
  phase: z.literal("closed_before_ref"),
  operationId: sha,
  originalTransportSettled: z.literal(true),
}).strict();
export type NativeArtifactGitPreRefClosure = z.infer<typeof NativeArtifactGitPreRefClosureSchema>;

export const NativeArtifactGitStepResultSchema = z.discriminatedUnion("phase", [
  NativeArtifactGitPreRefClosureSchema,
  z.object({ phase: z.literal("candidate"), candidateSha: objectId, reviewedPack: NativeReviewedPackReferenceSchema.optional() }).strict(),
  z.object({
    phase: z.literal("ref"),
    outcome: z.enum(["committed", "unchanged"]),
    identity: NativeCheckoutGitIdentitySchema,
  }).strict(),
]);
export type NativeArtifactGitStepResult = z.infer<typeof NativeArtifactGitStepResultSchema>;

export const NativeArtifactGitReceiptSchema = z.object({
  version: z.literal(1),
  operationId: sha,
  artifactId: NativeArtifactGitPlanSchema.innerType().shape.artifactId,
  artifactSha256: sha,
  expectedOld: objectId,
  terminalTree: objectId,
  candidateSha: objectId,
  outcome: z.enum(["committed", "unchanged"]),
  identity: NativeCheckoutGitIdentitySchema,
  originalTransportSettled: z.literal(true),
  reviewedPack: NativeReviewedPackReferenceSchema.optional(),
}).strict().superRefine((receipt, context) => {
  if (receipt.identity.tipSha !== (receipt.outcome === "committed" ? receipt.candidateSha : receipt.expectedOld) ||
      receipt.candidateSha.length !== receipt.expectedOld.length || receipt.candidateSha === receipt.expectedOld ||
      (receipt.reviewedPack !== undefined && receipt.outcome !== "committed")) {
    context.addIssue({ code: "custom", message: "The observed branch tip does not match publication outcome" });
  }
});
export type NativeArtifactGitReceipt = z.infer<typeof NativeArtifactGitReceiptSchema>;

export const NativeArtifactGitLookupResultSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("settled"), receipt: NativeArtifactGitReceiptSchema }).strict(),
  z.object({ state: z.literal("closed_before_ref") }).strict(),
  z.object({ state: z.literal("pending") }).strict(),
  z.object({ state: z.literal("reconciliation_required") }).strict(),
  z.object({ state: z.literal("unavailable") }).strict(),
]);
export type NativeArtifactGitLookupResult = z.infer<typeof NativeArtifactGitLookupResultSchema>;

export const NativeRetainedArtifactLookupResultSchema = z.discriminatedUnion("state", [
  z.object({
    state: z.literal("settled"),
    receipt: NativeArtifactGitReceiptSchema.refine(receipt => receipt.outcome === "committed"),
  }).strict(),
  z.object({ state: z.literal("unavailable") }).strict(),
]);
export type NativeRetainedArtifactLookupResult = z.infer<typeof NativeRetainedArtifactLookupResultSchema>;

export function parseNativeCheckoutGitIdentity(value: unknown, evidence: NativeCheckoutReadyEvidence): NativeCheckoutGitIdentity {
  const identity = NativeCheckoutGitIdentitySchema.parse(value);
  const { bootstrap, runtime } = evidence;
  if (JSON.stringify(identity.binding) !== JSON.stringify(runtime.commandBinding) ||
      identity.root.device !== runtime.root.device || identity.root.inode !== runtime.root.inode ||
      identity.sandboxBootId !== runtime.sandboxBootId || identity.metadataIdentity !== runtime.metadataIdentity ||
      identity.branch !== bootstrap.intent.workingBranch || identity.tipSha.length !== bootstrap.intent.authorizedCommitId.length)
    throw new Error("NATIVE_GIT_IDENTITY_PROVENANCE_MISMATCH");
  return freezeBootstrap(identity);
}
/** Actual observations remain nonqualifying until a trusted deployment/source
 * owner joins them. A provider START reference is deliberately named as such. */
export const NativeRuntimeObservationSchema = NativeCheckoutReadyEvidenceSchema.shape.runtime.omit({
  imageDigest: true, policySha256: true, receiptArtifactId: true, receiptSha256: true,
}).extend({ observedPolicySha256: sha, sandboxObjectId: z.string().regex(/^[a-f0-9]{64}$/), providerImageReference: z.string().min(1).max(2048),
  providerImageDigestReference: z.string().regex(/^sha256:[a-f0-9]{64}$/) }).strict();
export type NativeRuntimeObservation = z.infer<typeof NativeRuntimeObservationSchema>;

export function freezeBootstrap<T>(value: T): T {
  if (value && typeof value === "object") { for (const child of Object.values(value)) freezeBootstrap(child); Object.freeze(value); }
  return value;
}

export function parseNativeCheckoutReadyEvidence(value: unknown): NativeCheckoutReadyEvidence {
  const evidence = NativeCheckoutReadyEvidenceSchema.parse(value);
  const { bootstrap, runtime } = evidence;
  const observed = bootstrap.observation, binding = observed.binding;
  if (JSON.stringify(runtime.physicalBinding) !== JSON.stringify(bootstrap.physicalBinding) || bootstrap.witness.key !== `bootstrap-${binding.nonce}.json` || JSON.stringify(bootstrap.witness.binding) !== JSON.stringify(binding) ||
    bootstrap.witness.sandboxBootId !== observed.sandboxBootId || bootstrap.witness.workspaceRoot.device !== observed.root.device ||
    bootstrap.witness.workspaceRoot.inode !== observed.root.inode || bootstrap.witness.metadataIdentity !== bootstrap.metadataIdentity || bootstrap.head !== bootstrap.intent.authorizedCommitId || bootstrap.tree !== bootstrap.intent.authorizedTreeId ||
    bootstrap.branch !== bootstrap.intent.workingBranch || JSON.stringify(runtime.binding) !== JSON.stringify(binding) ||
    JSON.stringify({ ...runtime.commandBinding, nonce: binding.nonce }) !== JSON.stringify(binding) ||
    !runtime.resourceArtifactId.startsWith(`artifacts/${binding.sessionId}/`) || !runtime.commandArtifactId.startsWith(`artifacts/${binding.sessionId}/`) || runtime.helperSha256 !== observed.helperSha256 ||
    runtime.kernelRelease !== observed.kernelRelease || runtime.sandboxBootId !== observed.sandboxBootId ||
    runtime.executionDomainDigest !== binding.executionDomainDigest || runtime.sessionId !== binding.sessionId ||
    runtime.leaseId !== binding.leaseId || runtime.sandboxId !== binding.sandboxId || runtime.generation !== binding.generation || runtime.root.device !== observed.root.device || runtime.root.inode !== observed.root.inode ||
    runtime.metadataIdentity !== bootstrap.metadataIdentity || !evidence.artifact.id.startsWith(`artifacts/${binding.sessionId}/`) ||
    !runtime.receiptArtifactId.startsWith(`artifacts/${binding.sessionId}/`))
    throw new Error("NATIVE_BOOTSTRAP_PROVENANCE_MISMATCH");
  return freezeBootstrap(evidence);
}

// Shared private checkout operations used before handing the workspace to the agent.
export * from "./saved-plan.js";
export { FailedWorkspaceBaseSchema, FailedWorkspaceCaptureSchema } from "./failed-workspace.js";
export { archivePrefix, CLOUD_FILESYSTEM_PATH, type CloudFilesystemRequest } from "./cloud-filesystem.js";
