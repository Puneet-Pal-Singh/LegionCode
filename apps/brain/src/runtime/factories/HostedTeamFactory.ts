import type { RunEngineDependencies } from "@legioncode/execution-engine/runtime";
import type { NativeProviderBindingScope } from "@repo/persistence";
import {
  HarnessModelsRequestSchema, HarnessModelsResponseSchema, HarnessTeamCommandSchema, type HarnessTeamScope,
  AppServerEnvironmentIdSchema, containsTeamCredential, HarnessTeamResponseSchema, HarnessTeamScopeSchema,
} from "@repo/platform-protocol";
import { savedReviewReadiness, savedReviewReceipt } from "./HostedSavedReview";
import { createWriterTools } from "./HostedWriterTools";
import { formatDiagnosticLogLine } from "../../lib/diagnostic-log";
import { z } from "zod";
import { createHostedHarnessConnectionService } from "../../services/harness/HostedHarnessConnectionService";
import { createPostgresHostedHarnessControlPlane } from "../../services/harness/PostgresHostedHarnessControlPlane";
import { composeHostedHarnessTeam } from "../../services/harness/team/HostedHarnessTeam";
import { delegationSchema } from "../../services/harness/team/TeamStore";
import type { Env } from "../../types/ai";

const id = z.string().uuid();

// The hosted store is partitioned by user, placement, workspace and conversation.
// Run and child IDs are selectors within that partition, never authorization.
function ownedRuns(response: unknown, threadId: string) {
  const { runs } = HarnessTeamResponseSchema.parse(response);
  const seen = new Set<string>();
  for (const run of runs) {
    if (seen.has(run.id) || new Set(run.children.map(child => child.id)).size !== run.children.length)
      throw new Error("Ambiguous team receipt");
    seen.add(run.id);
  }
  return runs.filter(run => id.safeParse(run.id).success &&
    run.children.every(child => id.safeParse(child.id).success) &&
    (run.sourceTurnId ? run.sourceAttempt?.threadId === threadId : !run.sourceAttempt));
}

function unsafeReport(value: string) {
  return containsTeamCredential(value) ||
    /(?:authorization|cookie|api[-_]?key|password|secret|token)["']?\s*[:=]\s*\S+/iu.test(value) ||
    /\b(?:Bearer|Basic)\s+\S+|:\/\/[^/\s:@]+:[^/\s@]+@|\bAKIA[A-Z0-9]{16}\b/iu.test(value);
}

async function fingerprint(parts: readonly unknown[]) {
  const bytes = new TextEncoder().encode(JSON.stringify(parts));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

// Scope the public handle to this admission. Never return account IDs or labels.
async function zenCatalog(
  env: Env, scope: HarnessTeamScope, claimed: NativeProviderBindingScope, signal: AbortSignal,
) {
  const { workspaceId, environmentId } = scope;
  const owner = { userId: claimed.userId, workspaceId, environmentId };
  const context = { ...owner, signal };
  const plane = createPostgresHostedHarnessControlPlane(env, environmentId);
  const selected = await plane.within(context, async ports => {
    const saved = await ports.listOpenCodeApiKeyConnections?.("opencode-zen");
    if (!saved?.length) return;
    const instances = (await ports.repository.listInstances(owner)).filter(instance =>
      instance.harness === "opencode" && instance.userId === owner.userId &&
      instance.workspaceId === workspaceId && instance.environmentId === environmentId &&
      saved.some(item => item.connectionId === instance.connectionId));
    const [instance] = instances;
    if (instances.length !== 1 || !instance ||
        saved.filter(item => item.connectionId === instance.connectionId).length !== 1) return;
    const { instanceId, connectionId, authOwnerGeneration } = instance;
    const binding = await ports.connection(connectionId, "opencode");
    if (binding?.providerId !== "opencode-zen" || binding.credentialKind !== "api_key" ||
        binding.connectionId !== connectionId || binding.ownerGeneration !== authOwnerGeneration ||
        !Number.isSafeInteger(authOwnerGeneration) || authOwnerGeneration < 1 ||
        !Number.isSafeInteger(binding.tokenMaterialVersion) || binding.tokenMaterialVersion < 1) return;
    const params = HarnessModelsRequestSchema.parse({ workspaceId, environmentId, instanceId, connectionId });
    if (params.instanceId !== instanceId || params.connectionId !== connectionId) return;
    return { params, authOwnerGeneration, version: binding.tokenMaterialVersion };
  });
  if (!selected) return;
  signal.throwIfAborted();
  // The secure OpenCode catalog checks current public prices and all CLI
  // tiers in an empty profile, both here and again on actual generation.
  const { params } = selected;
  const service = createHostedHarnessConnectionService(plane);
  const catalog = HarnessModelsResponseSchema.parse(await service.models(context, params));
  if (!catalog.accountRevision || catalog.providerId !== "opencode-zen" || catalog.availability !== "available" ||
      catalog.workspaceId !== workspaceId || catalog.environmentId !== environmentId ||
      catalog.instanceId !== params.instanceId || catalog.connectionId !== params.connectionId ||
      catalog.models.some(model => model.publicFree !== true || unsafeReport(model.id))) return;
  const models = catalog.models.map(model => model.id);
  if (!models.length || models.length > 64 || new Set(models).size !== models.length) return;
  const route = await fingerprint(["zen-review/v1", owner, scope.sessionId, claimed.threadId,
    claimed.runId, claimed.turnId, claimed.runAttemptId, selected, catalog.accountRevision]);
  return { route, models, params, accountRevision: catalog.accountRevision };
}

// R2 reads may outlast the caller's signal. Discard a late result without
// blocking the parent or starting another observation.
function observeUntil<T>(signal: AbortSignal, read: () => Promise<T>) {
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    read().then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export function createHostedTeamPort(
  env: Env, claimed: NativeProviderBindingScope, attemptSignal?: AbortSignal, reviewAfterBuild = false,
  project?: { repository: string; branch: string; baseCommit: string },
): RunEngineDependencies["hostedTeam"] {
  const { userId, workspaceId, sessionId, threadId } = claimed;
  const placement = AppServerEnvironmentIdSchema.safeParse(env.APP_SERVER_ENVIRONMENT_ID);
  if (!placement.success || !env.EDIT_ARTIFACTS || !userId || !threadId) return;
  const parsed = HarnessTeamScopeSchema.safeParse({ workspaceId, sessionId, environmentId: placement.data });
  if (!parsed.success) return;
  const scope = Object.freeze(parsed.data);

  type Port = NonNullable<RunEngineDependencies["hostedTeam"]>;
  // Existing team status and cancellation stay available during a reviewed build.
  const enabled = !reviewAfterBuild && Boolean(env.HARNESS_TEAM_RUNTIME && env.SECURE_API);
  const writers = enabled && project ? createWriterTools(env, claimed, { ...project, environmentId: placement.data }) : undefined;
  let discovered: Awaited<ReturnType<typeof zenCatalog>>;
  let savedReady = false;
  let lookups = 0;
  let waits = 0;
  let submitted = false;
  const allowsReview = (route: string, modelId: string, savedChanges: boolean) =>
    (!savedChanges || savedReady) && !submitted && discovered?.route === route && discovered.models.some(id => id === modelId);

  const execute: Port = async (request, cancellation) => {
    const parent = attemptSignal ? AbortSignal.any([attemptSignal, cancellation]) : cancellation;
    parent.throwIfAborted();
    if (request.type === "task_writer_models" || request.type === "task_write" || request.type === "task_writer_status") {
      if (!writers) throw new Error("Writer unavailable.");
      return writers.execute(request, parent);
    }
    const seconds = request.type === "task_status" ? request.waitSeconds : undefined;
    if (seconds !== undefined && (request.type !== "task_status" || !request.runId ||
        !Number.isInteger(seconds) || seconds < 1 || seconds > 12 || ++waits > 3))
      throw new Error("Review wait unavailable");
    const timeout = seconds && AbortSignal.timeout(seconds * 1000);
    const signal = timeout ? AbortSignal.any([parent, timeout]) : parent;
    signal.throwIfAborted();
    const delegation = request.type === "task_delegate" ? delegationSchema.parse({
      turnId: claimed.turnId, threadId, runAttemptId: claimed.runAttemptId,
    }) : undefined;
    const parentScope = request.type === "task_review_changes"
      ? { threadId, reviewedBuild: true as const, returnToLead: request.returnToLead }
      : { threadId, delegation };
    const team = composeHostedHarnessTeam(env, userId, scope.environmentId, signal, parentScope);
    const read = () => observeUntil(signal, () => team.read(scope));
    let runs: ReturnType<typeof ownedRuns>;
    try {
      runs = ownedRuns(await read(), threadId);
    } catch (error) {
      parent.throwIfAborted();
      if (!timeout || !timeout.aborted || error !== timeout.reason) throw error;
      // No authorized snapshot yet. An empty list would imply there are no tasks.
      return JSON.stringify({ timedOut: true, snapshotAvailable: false });
    }
    signal.throwIfAborted();
    if (runs.some(run => run.sourceTurnId === claimed.turnId &&
        run.sourceAttempt?.runAttemptId === claimed.runAttemptId)) submitted = true;
    if (request.type === "task_models") {
      if (!enabled || ++lookups > 2) throw new Error("Review discovery unavailable");
      discovered = undefined;
      savedReady = false;
      const catalog = submitted ? undefined : await zenCatalog(env, scope, claimed, signal);
      const readiness = submitted ? "already_requested" : !catalog ? "no_unique_verified_free_route"
        : await savedReviewReadiness(env, claimed, scope.environmentId).catch(() => "attempt_unavailable");
      signal.throwIfAborted();
      discovered = catalog;
      savedReady = readiness === "ready";
      console.log(formatDiagnosticLogLine("team/review", "discovery", {
        placement: "hosted", scope: "attempt", readiness, modelCount: catalog?.models.length ?? 0,
      }));
      return JSON.stringify({ route: catalog?.route, models: catalog?.models ?? [], savedChanges: readiness });
    }
    if (request.type === "task_delegate" || request.type === "task_review_changes") {
      const { route, toolCallId } = request;
      const saved = request.type === "task_review_changes";
      const models = saved ? request.reviewers.map(item => item.modelId) : [request.modelId];
      if (saved && request.synthesisModelId) models.push(request.synthesisModelId);
      if (!enabled || !models.every(model => allowsReview(route, model, saved)) ||
          (saved ? !request.reviewers.length : unsafeReport(request.prompt)))
        throw new Error("Review selection unavailable");
      submitted = true;
      const fresh = await zenCatalog(env, scope, claimed, signal);
      if (!fresh || fresh.route !== route || !models.every(model => fresh.models.includes(model)))
        throw new Error("Review route changed");
      const { instanceId, connectionId } = fresh.params;
      const targetFor = (modelId: string) => ({ harness: "opencode", instanceId, connectionId, modelId, publicFree: true,
        accountRevision: fresh.accountRevision, label: "Public free · OpenCode Zen" } as const);
      // UUIDv8 from the claimed attempt and kernel-approved call, never provider arguments.
      const key = await fingerprint(["team-call/v1", userId, scope, threadId, claimed.runId,
        claimed.turnId, claimed.runAttemptId, toolCallId]);
      const runId = `${key.slice(0, 8)}-${key.slice(8, 12)}-8${key.slice(13, 16)}-a${key.slice(17, 20)}-${key.slice(20, 32)}`;
      if (saved) {
        if (await savedReviewReadiness(env, claimed, scope.environmentId) !== "ready")
          throw new Error("Review parent unavailable");
        const command = HarnessTeamCommandSchema.parse({
          type: "start", runId, prompt: "Review the supplied saved patch or answer. Prioritize actionable findings and report gaps in the evidence.",
          sourceTurnId: claimed.turnId, sourceAttempt: { threadId, runAttemptId: claimed.runAttemptId },
          reviewers: request.reviewers.map(({ modelId, focus }) => ({ ...targetFor(modelId), focus })),
          ...(request.synthesisModelId ? { synthesis: targetFor(request.synthesisModelId) } : {}),
        });
        if (command.type !== "start") throw new Error("Invalid review command");
        signal.throwIfAborted();
        const receipt = await team.command({ ...scope, command });
        signal.throwIfAborted();
        const result = savedReviewReceipt(command, ownedRuns(receipt, threadId).find(item => item.id === runId));
        console.log(formatDiagnosticLogLine("team/review", "waiting", {
          placement: "hosted", scope: "attempt", reviewerCount: command.reviewers.length,
          synthesis: request.returnToLead ? "lead" : command.synthesis ? "reviewer" : "none",
        }));
        return result;
      }
      const { prompt, modelId } = request;
      const target = targetFor(modelId);
      const command = HarnessTeamCommandSchema.parse({ type: "start", runId, prompt, reviewers: [target] });
      signal.throwIfAborted();
      const receipt = await team.command({ ...scope, command });
      signal.throwIfAborted();
      const run = ownedRuns(receipt, threadId).find(item => item.id === runId);
      const child = run?.children[0];
      if (!run || run.prompt !== prompt || run.sourceTurnId || run.replyTo || run.sourceStatus ||
          run.children.length !== 1 || child?.role !== "reviewer" || child.target.focus ||
          child.target.harness !== target.harness || child.target.publicFree !== true ||
          child.target.accountRevision !== target.accountRevision ||
          child.target.instanceId !== instanceId || child.target.connectionId !== connectionId ||
          child.target.modelId !== modelId || child.target.label !== target.label)
        throw new Error("Review admission unconfirmed");
      return JSON.stringify({ runId, childId: child.id, state: child.state });
    }
    if (request.type === "task_status") {
      const states = (list: typeof runs) => list.filter(run => !request.runId || run.id === request.runId)
        .map(run => ({
          runId: run.id, createdAt: run.createdAt, sourceStatus: run.sourceStatus,
          children: run.children.map(({ id, role, state }) => ({ childId: id, role, state })),
        }));
      const initial = states(runs);
      if (!timeout || !seconds) return JSON.stringify({ runs: initial });
      if (!initial.some(run => run.children.some(child => child.state === "queued" || child.state === "running")))
        return JSON.stringify({ runs: initial });
      // Reauthorize every observation. The wait never claims, stops or retries work.
      const before = JSON.stringify(initial);
      try {
        for (let poll = 0; poll < 6; poll++) {
          await observeUntil(signal, () => new Promise<void>(resolve =>
            setTimeout(resolve, Math.min(2000, seconds * 500))));
          const current = states(ownedRuns(await read(), threadId));
          signal.throwIfAborted();
          if (JSON.stringify(current) !== before) return JSON.stringify({ runs: current });
        }
      } catch (error) {
        parent.throwIfAborted();
        if (!timeout.aborted || error !== timeout.reason) throw error;
      }
      return JSON.stringify({ runs: initial, timedOut: true });
    }

    const run = runs.find(item => item.id === request.runId);
    const child = run?.children.find(item => item.id === request.childId);
    if (!run || !child) throw new Error("Team task unavailable");
    const selection = { runId: run.id, childId: child.id };
    if (request.type === "task_report") {
      if (child.state !== "completed" || !child.output?.trim() || unsafeReport(child.output))
        throw new Error("Team report unavailable");
      return JSON.stringify({ ...selection, untrustedReport: child.output });
    }
    if (request.type !== "task_stop" || (child.state !== "queued" && child.state !== "running"))
      throw new Error("Team task is not active");
    const receipt = await team.command({ ...scope, command: { type: "stop", ...selection } });
    signal.throwIfAborted();
    const confirmed = ownedRuns(receipt, threadId).find(item => item.id === run.id);
    if (confirmed?.children.find(item => item.id === child.id)?.state !== "stopped")
      throw new Error("Team stop unconfirmed");
    return JSON.stringify({ ...selection, state: "stopped" });
  };
  const savedReviewStatus: Port["savedReviewStatus"] = reviewAfterBuild ? "already_scheduled"
    : enabled ? "available" : "runtime_unavailable";
  return Object.assign(execute, { savedReviewStatus, ...(enabled ? { allowsReview } : {}),
    ...(writers ? { writerDestination: writers.destination } : {}) });
}
