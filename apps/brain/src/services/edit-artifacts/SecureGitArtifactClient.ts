import { FailedWorkspaceCaptureSchema } from "@repo/worker-protocol/private/failed-workspace";
import type { TaskCheckout } from "@repo/platform-protocol";
import { z } from "zod";
import type { SecureExecutionWorkspaceScope } from "../../runtime/RuntimeWorkspaceScope";
import type { ResumeWorkspaceSnapshotRef } from "../../runtime/task-workspaces/ResumeWorkspaceSnapshotStore";
import type { Env } from "../../types/ai";
import type { SecureExecutionSessionPort } from "../secure-execution/SecureExecutionSessionClient";

export interface PreparedRestoreAuthority {
  readonly signal: AbortSignal;
  readonly prepared: { id: string; sha256: string; network: "open" | "restricted" | null };
  readonly inspectOnly?: true;
}

export type BuildRestoreAuthority = PreparedRestoreAuthority | { readonly proof: string; readonly signal: AbortSignal };

interface PluginSuccessPayload {
  success: true;
  output?: unknown;
}

interface PluginErrorPayload {
  success: false;
  error?: string;
}

const PatchCapturePayloadSchema = z.object({
  patch: z.string(),
  baseCommitSha: z.string().min(1).nullable(),
  branch: z.string().min(1).nullable(),
});
const WorktreeSnapshotPayloadSchema = z.object({
  treeSha: z.string().regex(/^[a-f0-9]{40,64}$/iu),
  headSha: z.string().regex(/^[a-f0-9]{40,64}$/iu),
});
const SnapshotDiffPayloadSchema = z.object({
  files: z.array(
    z.object({
      path: z.string().min(1),
      previousPath: z.string().min(1).nullable(),
      status: z.enum([
        "added",
        "copied",
        "deleted",
        "modified",
        "renamed",
        "type_changed",
        "unmerged",
        "untracked",
      ]),
      additions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative(),
    }),
  ),
  patch: z.string(),
});
const SnapshotPatchPayloadSchema = z.object({
  baseCommitSha: z.string().regex(/^[a-f0-9]{40,64}$/u),
  terminalTreeSha: z.string().regex(/^[a-f0-9]{40,64}$/u),
  patch: z.string(),
});
const CanonicalExecutionResponseSchema = z.object({
  taskId: z.string().min(1),
  status: z.enum(["success", "failure", "timeout", "cancelled"]),
  output: z.string().optional(),
  error: z
    .object({
      message: z.string().optional(),
    })
    .optional(),
});
const GitStatusPayloadSchema = z.object({
  files: z.array(
    z.object({
      path: z.string().min(1),
      status: z.string().min(1),
      additions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative(),
      isStaged: z.boolean(),
    }),
  ),
  ahead: z.number().int(),
  behind: z.number().int(),
  branch: z.string(),
  repoIdentity: z.string().nullable().optional(),
  hasStaged: z.boolean(),
  hasUnstaged: z.boolean(),
  gitAvailable: z.literal(true),
});

export interface CapturedGitPatch {
  patch: string;
  baseCommitSha: string | null;
  branch: string | null;
}

type CanonicalExecutionResponse = z.infer<
  typeof CanonicalExecutionResponseSchema
>;
export type CapturedGitStatus = z.infer<typeof GitStatusPayloadSchema>;
type WorktreeSnapshot = Readonly<z.infer<typeof WorktreeSnapshotPayloadSchema>>;
export type CapturedGitSnapshotDiff = z.infer<typeof SnapshotDiffPayloadSchema>;

export class SecureGitArtifactClient {
  constructor(
    private readonly env: Env,
    private readonly brainSessionId: string,
    private readonly runId: string,
    private readonly workspaceScope: SecureExecutionWorkspaceScope,
    private readonly executionSession: SecureExecutionSessionPort,
    private readonly assertCanDispatch?: () => void,
    private readonly restoreCheckout?: Readonly<Pick<TaskCheckout,
      "checkoutId" | "secureSessionId" | "leaseId" | "sandboxId" | "generation"
    >>,
  ) {}

  async capturePatch(input: {
    baselineTree: string;
    files: string[];
  }): Promise<CapturedGitPatch | null> {
    const payload = await this.executeGitAction("git_patch_capture", input);
    assertPluginSuccess(payload, "git_patch_capture");
    const output = parseJsonOutput(payload.output);
    const parsed = PatchCapturePayloadSchema.parse(output);
    return parsed.patch.trim().length > 0 ? parsed : null;
  }

  async captureWorktreeSnapshot(): Promise<WorktreeSnapshot> {
    return this.captureSnapshot();
  }

  private async captureSnapshot(restoreCheckoutId?: TaskCheckout["checkoutId"]): Promise<WorktreeSnapshot> {
    const payload = await this.executeGitAction("git_worktree_snapshot", { restoreCheckoutId });
    assertPluginSuccess(payload, "git_worktree_snapshot");
    const schema = restoreCheckoutId
      ? WorktreeSnapshotPayloadSchema.extend({ restoreCheckoutId: z.literal(restoreCheckoutId) })
      : WorktreeSnapshotPayloadSchema;
    return schema.parse(parseJsonOutput(payload.output));
  }

  async diffWorktreeSnapshots(input: {
    startTree: string;
    terminalTree: string;
  }): Promise<CapturedGitSnapshotDiff> {
    const payload = await this.executeGitAction("git_snapshot_diff", input);
    assertPluginSuccess(payload, "git_snapshot_diff");
    const parsed = SnapshotDiffPayloadSchema.safeParse(
      parseJsonOutput(payload.output),
    );
    if (!parsed.success) {
      const issues = parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "payload"}: ${issue.message}`)
        .join("; ");
      throw new Error(`Git snapshot diff contract mismatch: ${issues}`);
    }
    return parsed.data;
  }

  async exportWorktreeSnapshotPatch(input: {
    baseCommitSha: string;
    terminalTreeSha: string;
  }): Promise<z.infer<typeof SnapshotPatchPayloadSchema>> {
    const payload = await this.executeGitAction("git_snapshot_export", {
      baseCommitSha: input.baseCommitSha,
      terminalTree: input.terminalTreeSha,
    });
    assertPluginSuccess(payload, "git_snapshot_export");
    const parsed = SnapshotPatchPayloadSchema.safeParse(
      parseJsonOutput(payload.output),
    );
    if (!parsed.success) {
      throw new Error("Git snapshot export contract mismatch");
    }
    if (
      parsed.data.baseCommitSha !== input.baseCommitSha ||
      parsed.data.terminalTreeSha !== input.terminalTreeSha
    ) {
      throw new Error("Git snapshot export returned mismatched provenance");
    }
    return parsed.data;
  }

  async capturePortableWorktreeSnapshot(input: {
    baseCommitSha: string;
  }): Promise<z.infer<typeof SnapshotPatchPayloadSchema>> {
    const { treeSha: terminalTreeSha } = await this.captureWorktreeSnapshot();
    return await this.exportWorktreeSnapshotPatch({
      baseCommitSha: input.baseCommitSha,
      terminalTreeSha,
    });
  }

  async captureFailedBuild(checkout: TaskCheckout, baseCommitSha: string, proof: string, signal?: AbortSignal) {
    const secret = this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
    const session = await this.executionSession.acquire();
    const { leaseId, sandboxId, generation } = checkout;
    if (!secret || session.nativeSandboxBinding || session.lease.executionDomainDigest ||
        session.sessionId !== checkout.secureSessionId || session.lease.leaseId !== leaseId ||
        session.lease.sandboxId !== sandboxId || session.lease.generation !== generation ||
        checkout.status !== "active" || !(session.expiresAt > Date.now()) || !/^[a-f0-9]{64}$/.test(proof))
      throw new Error("Original Build unavailable");
    const taskId = crypto.randomUUID();
    const timeout = AbortSignal.timeout(30_000);
    const stop = signal ? AbortSignal.any([timeout, signal]) : timeout;
    stop.throwIfAborted();
    const response = await this.env.SECURE_API.fetch(buildSecureApiUrl(this.brainSessionId, "/api/v1/execute"), {
      method: "POST", redirect: "manual", signal: stop as import("@cloudflare/workers-types").AbortSignal,
      headers: { Authorization: "Bearer " + session.token, "Content-Type": "application/json",
        "X-Internal-Runtime-Secret": secret, "X-Build-Reservation": proof },
      body: JSON.stringify({ sessionId: session.sessionId, taskId, action: "git.execute",
        borrowedLease: { leaseId, sandboxId, generation },
        params: { action: "capture_failed_build", workspaceScope: this.workspaceScope,
          checkoutId: checkout.checkoutId, baseCommitSha, baseTreeSha: checkout.startTreeId } }),
    });
    if (response.status !== 200 || response.redirected || response.headers.get("X-Build-Reservation") !== proof)
      throw new Error("Build capture unavailable");
    const { capture } = z.object({ taskId: z.literal(taskId), leaseId: z.literal(leaseId),
      capture: FailedWorkspaceCaptureSchema }).strict().parse(await response.json());
    stop.throwIfAborted();
    if (capture.baseCommitSha !== baseCommitSha || capture.baseTreeSha !== checkout.startTreeId)
      throw new Error("Build capture base changed");
    return capture;
  }

  async restoreWorkspaceBuild(
    checkout: TaskCheckout, snapshot: ResumeWorkspaceSnapshotRef, patch: string, authority: BuildRestoreAuthority,
  ): Promise<void> {
    const { signal } = authority;
    const prepared = "prepared" in authority ? authority.prepared : undefined;
    const secret = this.env.INTERNAL_RUNTIME_EVENT_SECRET?.trim();
    const session = await this.executionSession.acquire();
    const { leaseId, sandboxId, generation } = checkout;
    if (!secret || session.nativeSandboxBinding || session.lease.executionDomainDigest ||
        session.sessionId !== checkout.secureSessionId || session.lease.leaseId !== leaseId ||
        session.lease.sandboxId !== sandboxId || session.lease.generation !== generation ||
        !(session.expiresAt > Date.now())) throw new Error("Original Build session unavailable");
    const taskId = crypto.randomUUID();
    const workspaceScope = this.workspaceScope;
    const post = (proof: string, params: Record<string, unknown>, timeout: AbortSignal) => this.env.SECURE_API.fetch(
      buildSecureApiUrl(this.brainSessionId, "/api/v1/execute"), {
        method: "POST", redirect: "manual",
        signal: timeout as import("@cloudflare/workers-types").AbortSignal,
        headers: { Authorization: "Bearer " + session.token, "Content-Type": "application/json",
          "X-Internal-Runtime-Secret": secret, "X-Build-Reservation": proof },
        body: JSON.stringify({ sessionId: session.sessionId, taskId, action: "git.execute",
          borrowedLease: { leaseId, sandboxId, generation }, params }),
      });
    this.assertCanDispatch?.();
    signal.throwIfAborted();
    const cancellation = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
    let proof: string;
    if ("proof" in authority) {
      proof = authority.proof;
    } else {
      const response = await post("observe", { action: "workspace_restore_prepare", workspaceScope, prepared }, cancellation);
      if (response.status !== 200 || response.redirected) throw new Error("Prepared checkout unavailable");
      z.object({ taskId: z.literal(taskId), leaseId: z.literal(leaseId) }).strict().parse(await response.json());
      proof = response.headers.get("X-Build-Reservation") ?? "";
      this.assertCanDispatch?.();
      cancellation.throwIfAborted();
    }
    if (!/^[a-f0-9]{64}$/.test(proof)) throw new Error("Invalid Build restore proof");
    let stopped: Promise<boolean> | undefined;
    const stop = () => {
      stopped ??= post(proof, { action: "workspace_restore_stop", workspaceScope }, AbortSignal.timeout(10_000))
        .then(response => response.status === 204 && !response.redirected, () => false);
    };
    cancellation.addEventListener("abort", stop, { once: true });
    try {
      const response = await post(proof, { action: "workspace_restore", prepared,
        inspectOnly: "prepared" in authority ? authority.inspectOnly : undefined, workspaceScope, patch, restoration: {
          snapshot, baseTreeSha: checkout.startTreeId, checkoutId: checkout.checkoutId, runAttemptId: checkout.runAttemptId,
        } }, cancellation);
      if (response.status !== 200 || response.redirected || response.headers.get("X-Build-Reservation") !== proof)
        throw new Error("Build restore unconfirmed");
      z.object({ taskId: z.literal(taskId), leaseId: z.literal(leaseId), treeSha: z.literal(snapshot.terminalTreeSha) })
        .strict().parse(await response.json());
      cancellation.throwIfAborted();
    } finally {
      cancellation.removeEventListener("abort", stop);
      if (stopped && !await stopped) throw new Error("Restore Stop unconfirmed");
      this.assertCanDispatch?.();
    }
  }

  async getStatus(): Promise<CapturedGitStatus | null> {
    const payload = await this.executeGitAction("git_status", {});
    assertPluginSuccess(payload, "git_status");
    const output = parseJsonOutput(payload.output);
    const parsed = GitStatusPayloadSchema.safeParse(output);
    return parsed.success ? parsed.data : null;
  }

  async applyPatch(patch: string): Promise<void> {
    const dryRun = await this.executeGitAction("git_patch_apply", {
      patch,
      dryRun: true,
    });
    assertPluginSuccess(dryRun, "git_patch_apply --check");

    const applied = await this.executeGitAction("git_patch_apply", {
      patch,
      dryRun: false,
    });
    assertPluginSuccess(applied, "git_patch_apply");
  }

  private async executeGitAction(
    action: string,
    payload: Record<string, unknown>,
  ): Promise<PluginSuccessPayload | PluginErrorPayload> {
    this.assertCanDispatch?.();
    const secureSession = await this.executionSession.acquire();
    // Each snapshot, dry run and real apply acquires independently. A Stop
    // observed during any of them must prevent the next dispatch.
    this.assertCanDispatch?.();
    const checkout = this.restoreCheckout;
    if (checkout && (
      secureSession.nativeSandboxBinding !== undefined ||
      !Number.isSafeInteger(secureSession.expiresAt) ||
      secureSession.expiresAt <= Date.now() ||
      secureSession.sessionId !== checkout.secureSessionId ||
      secureSession.lease.leaseId !== checkout.leaseId ||
      secureSession.lease.sandboxId !== checkout.sandboxId ||
      secureSession.lease.generation !== checkout.generation ||
      secureSession.lease.executionDomainDigest !== undefined
    )) {
      throw new Error("Saved progress checkout lease changed");
    }
    const taskId = `artifact-${crypto.randomUUID()}`;
    const response = await this.env.SECURE_API.fetch(
      buildSecureApiUrl(this.brainSessionId, "/api/v1/execute"),
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secureSession.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          sessionId: secureSession.sessionId,
          borrowedLease: this.executionSession.borrowedLease,
          // Secure Agent API includes this value in a signed runtime-event
          // idempotency key together with the run, session, and event type.
          // Keep it opaque and bounded; repeating the action/run here can push
          // otherwise valid internal Git operations past the 200 byte contract.
          taskId,
          action: "git.execute",
          params: {
            action,
            runId: this.runId,
            workspaceScope: this.workspaceScope,
            ...payload,
          },
          // A snapshot includes multiple bounded Git commands and a full index scan.
          timeout: action === "git_worktree_snapshot" ? 90_000 : 20_000,
        }),
      },
    );

    if (!response.ok) {
      throw new Error(`Git ${action} failed with HTTP ${response.status}`);
    }

    const schema = checkout
      ? CanonicalExecutionResponseSchema.extend({
          taskId: z.literal(taskId),
          leaseId: z.literal(checkout.leaseId),
        }).refine(
          (receipt) => receipt.status !== "success" || receipt.error === undefined,
          "Successful restore receipt contains an error",
        )
      : CanonicalExecutionResponseSchema;
    return normalizeCanonicalGitResponse(schema.parse(await response.json()));
  }
}

function buildSecureApiUrl(muscleSession: string, pathname: string): string {
  const url = new URL(pathname, "http://internal/");
  url.searchParams.set("session", muscleSession);
  return url.toString();
}

function normalizeCanonicalGitResponse(
  response: CanonicalExecutionResponse,
): PluginSuccessPayload | PluginErrorPayload {
  if (response.status === "success") {
    return { success: true, output: response.output };
  }
  return {
    success: false,
    error: response.error?.message ?? `Git execution ${response.status}`,
  };
}

function assertPluginSuccess(
  payload: PluginSuccessPayload | PluginErrorPayload,
  action: string,
): asserts payload is PluginSuccessPayload {
  if (payload.success) {
    return;
  }
  throw new Error(`Git ${action} failed: ${payload.error ?? "unknown error"}`);
}

function parseJsonOutput(output: unknown): unknown {
  if (typeof output !== "string") {
    return output;
  }
  return JSON.parse(output) as unknown;
}
