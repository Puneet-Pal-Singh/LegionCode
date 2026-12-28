import { publishedSandbox } from "../plugins/git/SavedPlan";
import { parseNativeCommandClosure } from "@repo/shared-types/native-command-closure";
import { parseNativeCheckoutReadyEvidence } from "@repo/worker-protocol/private/native-checkout-bootstrap";
import { nativeCommandScope } from "../core/OwnedNativeCommandSession";
import type { SandboxExecutionLease } from "../ports/SandboxExecutionLease";
import { enforceLaunchSafetyForRoute } from "../services/LaunchSafetyService";
import { clonePinnedWorkspace } from "@repo/git-service/pinned-checkout";
import { CloudInspectionResultSchema, archivePrefix, CloudFilesystemRequestSchema, type CloudFilesystemRequest } from "@repo/worker-protocol/private/cloud-filesystem";
import type { Env } from "../index";
import { SandboxGitCommandExecutor } from "../plugins/git/SandboxGitCommandExecutor";
import { runSafeCommand } from "../plugins/security/SafeCommand";
import { sameSandboxExecutionLease, sameWorkspaceScope } from "../ports/SandboxExecutionLease";
import { authorizeSessionRequest } from "./SessionAPI";

type Build = Extract<CloudFilesystemRequest, { action: "build" }>;
type Snapshot = Extract<CloudFilesystemRequest, { action: "restore" | "configure" }>["snapshot"];
type Box = ReturnType<Env["Sandbox"]["getByName"]>;
const source = "/opt/legioncode/build-source";
const helper = "/opt/legioncode/cloud-filesystem.py";
const path = (repo: Build["repositories"][number]) => repo.owner + "/" + repo.name;

async function command(box: Box, command: "mkdir" | "python3", args: string[], start = false) {
  const result = await runSafeCommand(box, {
    command, args, toolName: "environment.prepare", timeoutMs: 300_000, borrowedLease: !start,
  }, [command]);
  if (result.exitCode !== 0) throw new Error("Workspace operation failed");
}

async function checkHead(box: Box, cwd: string, repo: Build["repositories"][number]) {
  const git = new SandboxGitCommandExecutor(box, { borrowedLease: true }, "environment.verify");
  const head = await git.execute({ cwd, args: ["rev-parse", "HEAD", "HEAD^{tree}"], readOnlyProbe: true });
  if (head.exitCode || head.stdout.trim() !== repo.commit + "\n" + repo.tree) throw new Error("Checkout mismatch");
}

async function checkout(box: Box, input: Build, primaryOnly = false) {
  const git = new SandboxGitCommandExecutor(box, { borrowedLease: true }, "environment.clone");
  const header = Buffer.from("x-access-token:" + input.gitToken).toString("base64");
  for (const [i, repo] of input.repositories.entries()) {
    if (primaryOnly && i) break;
    const worktree = i ? source + "/cloud-repos/" + path(repo) : source;
    // Reserve the entire mount point before following any repository-controlled path.
    if (i === 1) await command(box, "mkdir", [source + "/cloud-repos"]);
    await command(box, "mkdir", i ? ["-p", worktree] : [worktree], i === 0);
    const result = await clonePinnedWorkspace({
      url: "https://github.com/" + path(repo) + ".git", worktree, authorizedCommitId: repo.commit,
      authEnvironment: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic " + header },
    }, git);
    if (result.exitCode !== 0) throw new Error("Pinned checkout failed");
    await checkHead(box, worktree, repo);
  }
}

async function restore(box: Box, owner: string, snapshot: Snapshot, root: string) {
  await checkHead(box, root, snapshot.repositories[0]!);
  await box.restoreEnvironment(owner, { id: snapshot.id, size: snapshot.size, sha256: snapshot.sha256 });
  await command(box, "python3", ["-I", helper, "restore", root]);
  for (const repo of snapshot.repositories.slice(1)) await checkHead(box, root + "/cloud-repos/" + path(repo), repo);
}

type Inspection = Extract<CloudFilesystemRequest, { action: "inspect" }>;

// Review uses a fixed command inside the original isolated namespace. It never
// borrows the legacy executor, takes a client path or starts a replacement.
async function inspectNativeChanges(runtime: Record<string, unknown>, lease: SandboxExecutionLease,
  target: Extract<Inspection["target"], { kind: "checkout" }>,
  operation: Extract<Inspection["operation"], { kind: "changes" }>) {
  const { sessionId, runId } = target;
  if (typeof runtime.getNativeCheckoutReadyEvidence !== "function" || typeof runtime.executeTask !== "function")
    throw new Error("Original checkout unavailable");
  const ready = parseNativeCheckoutReadyEvidence(await runtime.getNativeCheckoutReadyEvidence.call(runtime, sessionId, lease));
  const { intent } = ready.bootstrap;
  const prepared = intent.prepared;
  if (intent.root !== lease.workspaceScope.root || intent.authorizedTreeId !== target.startTree ||
      prepared?.id !== target.snapshot?.id || prepared?.sha256 !== target.snapshot?.sha256 ||
      JSON.stringify(prepared?.repositories) !== JSON.stringify(target.snapshot?.repositories))
    throw new Error("Mismatched checkout scope");
  const repo = prepared?.repositories[operation.index];
  if (operation.index && !repo) throw new Error("Missing checkout");
  const root = operation.index && repo ? intent.root + "/cloud-repos/" + path(repo) : intent.root;
  const base = operation.base === "head" ? "HEAD" : repo?.tree ?? intent.authorizedTreeId;
  if (!/^[/a-zA-Z0-9_.-]+$/.test(root) || !/^(?:HEAD|[0-9a-f]{40})$/.test(base)) throw new Error("Invalid comparison");
  const taskId = "inspect-" + crypto.randomUUID();
  const scope = nativeCommandScope(sessionId, lease, taskId);
  if (!scope) throw new Error("Missing execution authority");
  const command = `/usr/bin/python3 -I /opt/legioncode/container-tools/inspect-changes.py '${root}' '${base}'`;
  const result = await runtime.executeTask.call(runtime, sessionId, {
    taskId, lease, timeout: 15_000, retryable: false, action: "bash.execute", params: { runId, action: "run", command },
  });
  if (result?.status !== "success" || result.taskId !== taskId || result.leaseId !== lease.leaseId ||
      typeof result.output !== "string" || lease.expiresAt <= Date.now() ||
      parseNativeCommandClosure(result.nativeCommandClosure, scope)?.state !== "settled")
    throw new Error("Original comparison unavailable");
  const inspection = CloudInspectionResultSchema.parse(JSON.parse(result.output));
  if (inspection.kind !== "changes" || (base !== "HEAD" && inspection.base !== base)) throw new Error("Invalid comparison");
  return Response.json({ inspection });
}

async function inspect(request: Request, env: Env, runtime: Record<string, unknown>, input: Inspection) {
  const { target, operation } = input;
  if (operation.kind === "describe" || operation.kind === "ssh") return new Response(null, { status: 400 });
  let box: Box;
  let access: import("../runtime/Sandbox").PlanAccess | undefined;
  let root: string;
  if (target.kind === "checkout") {
    const auth = await authorizeSessionRequest(request, runtime, target.sessionId);
    if (!auth.ok) return auth.response;
    const { lease, workspaceScope, executionDomain, runId, cleanupInProgress } = auth.session;
    if (cleanupInProgress || lease.expiresAt <= Date.now() ||
        lease.leaseId !== target.leaseId || lease.generation !== target.generation ||
        runId !== target.runId || lease.owner !== target.sessionId ||
        !/^\/home\/sandbox\/checkouts\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(workspaceScope.root))
      return new Response(null, { status: 409 });
    if (executionDomain || lease.executionDomainDigest) {
      if (operation.kind !== "changes" || executionDomain?.domain !== "legioncode_native" ||
          executionDomain.scope.userId !== input.owner) return new Response(null, { status: 403 });
      const denied = await enforceLaunchSafetyForRoute(request, env, "execute_task");
      if (denied) return denied;
      return inspectNativeChanges(runtime, lease, target, operation);
    }
    root = workspaceScope.root;
    access = auth.session.planAccess;
    box = env.Sandbox.getByName(lease.sandboxId);
  } else {
    root = source;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([input.owner, target.snapshot.id])));
    box = env.Sandbox.getByName("preview-v2-" + Buffer.from(digest).toString("hex").slice(0, 48));
    if (target.gitToken) {
      const claim = await box.claimPreview();
      if (claim === "busy") return Response.json({ stage: "starting" }, { status: 409 });
      if (claim === "start") {
        try {
          if (target.snapshot.access) {
            if (!target.access) throw new Error("Missing access policy");
            await box.prepareNetwork(target.snapshot.access.unrestricted);
          }
          await checkout(box, { action: "build", owner: input.owner, repositories: target.snapshot.repositories,
            gitToken: target.gitToken, installScript: "" }, true);
          await restore(box, input.owner, target.snapshot, root);
          if (target.access) await box.activateNetwork(target.access);
        } catch (error) {
          await box.destroy();
          throw error;
        } finally {
          await box.finishPreview();
        }
      }
    }
  }
  if (operation.kind === "http") {
    if (!target.snapshot?.access?.ports.includes(operation.port)) return new Response(null, { status: 403 });
    return Response.json({ inspection: await box.previewHttp(operation.port) });
  }
  const args = operation.kind === "desktop"
    ? ["-I", "/opt/legioncode/cloud-desktop.py", root, JSON.stringify(operation)]
    : reviewArgs(root, target, operation);
  const executable = operation.kind === "desktop" ? "python3" : "setpriv";
  const result = await runSafeCommand(access ? publishedSandbox(box, access) : box, {
    command: executable, args, borrowedLease: true, timeoutMs: 15000, toolName: "environment." + operation.kind,
  }, [executable]);
  if (result.exitCode !== 0) {
    // Only classify fixed diagnostics. Never forward program output, input or paths.
    const stage = operation.kind === "changes" ? "comparison"
      : result.status === "timeout" ? "timeout"
      : result.stderr.includes("Display unavailable") ? "display"
      : result.stderr.includes("xauth") ? "display authentication"
      : result.stderr.includes("ImageGrab") ? "capture"
      : result.stderr.includes("PermissionError") ? "display permissions"
      : result.stderr.includes("Control expired") ? "control"
      : result.stderr.includes("Reconnect to desktop") ? "disconnected" : "desktop startup";
    return Response.json({ stage }, { status: 409 });
  }
  const inspection = CloudInspectionResultSchema.parse(JSON.parse(result.stdout));
  if (inspection.kind !== operation.kind) throw new Error("Invalid inspection");
  return Response.json({ inspection });
}

function reviewArgs(root: string, target: Inspection["target"],
  operation: Extract<Inspection["operation"], { kind: "changes" }>) {
  const repo = target.snapshot?.repositories[operation.index];
  if (operation.index && !repo) throw new Error("Unknown repository");
  const cwd = operation.index && repo ? root + "/cloud-repos/" + path(repo) : root;
  const base = operation.base === "head" ? "HEAD"
    : !operation.index && target.kind === "checkout" ? target.startTree : repo?.tree;
  if (!base) throw new Error("Missing comparison base");
  return ["--no-new-privs", "--reuid", "65531", "--regid", "65531", "--clear-groups",
    "/usr/bin/python3", "-I", "/opt/legioncode/inspect-changes.py", cwd, base];
}

// Service binding only. Neither the browser nor a task tool can choose an R2 key or a sandbox.
export async function handleCloudFilesystem(request: Request, env: Env, runtime: Record<string, unknown>) {
  const parsed = CloudFilesystemRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  const input = parsed.data;
  let stage = "authorization";
  let pending: string | undefined;
  try {
    if (input.action === "inspect") {
      stage = input.target.kind === "preview" ? "preview restore" : "inspection";
      return await inspect(request, env, runtime, input);
    }
    if (input.action === "restore" || input.action === "configure") {
      const auth = await authorizeSessionRequest(request, runtime, input.sessionId);
      if (!auth.ok) return auth.response;
      const { lease, workspaceScope, executionDomain, runId } = auth.session;
      if (executionDomain || lease.leaseId !== input.leaseId || lease.generation !== input.generation ||
          workspaceScope.root !== input.root || runId !== input.runId) return new Response(null, { status: 409 });
      stage = "restore";
      if (auth.session.cleanupInProgress || lease.expiresAt <= Date.now() || lease.owner !== input.sessionId)
        return new Response(null, { status: 409 });
      const box = env.Sandbox.getByName(lease.sandboxId);
      if (input.action === "configure") {
        if (!input.snapshot.access) return new Response(null, { status: 400 });
        await box.prepareNetwork(input.snapshot.access.unrestricted);
        return Response.json({ configured: true });
      }
      if (Boolean(input.snapshot.access) !== Boolean(input.access)) throw new Error("Missing environment policy");
      if (request.signal.aborted || workspaceScope.runId !== input.runId ||
          !sameWorkspaceScope(workspaceScope, lease.workspaceScope)) return new Response(null, { status: 409 });

      const expected = structuredClone(lease);
      const { createdAt, expiresAt } = auth.session;
      // Keep the final check synchronous with network dispatch or reporting readiness.
      const validate = (current: Awaited<ReturnType<typeof authorizeSessionRequest>>) => {
        if (!current.ok) return current.response;
        const session = current.session;
        const now = Date.now();
        if (request.signal.aborted || session.executionDomain || session.cleanupInProgress ||
            session.createdAt !== createdAt || session.expiresAt !== expiresAt || !(expiresAt > now) ||
            session.runId !== input.runId || !(expected.expiresAt > now) ||
            !sameSandboxExecutionLease(session.lease, expected) ||
            !sameWorkspaceScope(session.workspaceScope, expected.workspaceScope))
          return new Response(null, { status: 409 });
      };
      await restore(box, input.owner, input.snapshot, input.root);
      const afterRestore = validate(await authorizeSessionRequest(request, runtime, input.sessionId));
      if (afterRestore) return afterRestore;
      if (input.access) {
        await box.activateNetwork(input.access);
        const afterActivation = validate(await authorizeSessionRequest(request, runtime, input.sessionId));
        if (afterActivation) return afterActivation;
      }
      return Response.json({ restored: input.snapshot.id });
    }
    if (input.action !== "build") return new Response(null, { status: 400 });
    stage = "checkout";
    const builder = env.Sandbox.getByName("draft-" + crypto.randomUUID());
    let snapshot: Snapshot;
    try {
      await checkout(builder, input);
      request.signal.throwIfAborted();
      stage = "installation";
      if (input.variables?.length)
        await builder.writeFile("/opt/legioncode/variables.json", JSON.stringify(Object.fromEntries(input.variables.map(v => [v.key, v.value]))));
      await builder.writeFile("/opt/legioncode/install.sh", input.installScript + "\n");
      await command(builder, "python3", ["-I", helper, "prepare", ...input.repositories.slice(1).map(path)]);
      request.signal.throwIfAborted();
      stage = "archive";
      const record = await builder.captureEnvironment(input.owner);
      pending = archivePrefix(input.owner) + record.id + ".tar.zst";
      snapshot = { version: 1, id: record.id, sha256: record.sha256, size: record.size,
        preparedAt: new Date().toISOString(), repositories: input.repositories };
    } finally {
      await builder.destroy();
    }
    stage = "verification";
    const verifier = env.Sandbox.getByName("draft-" + crypto.randomUUID());
    try {
      await checkout(verifier, input, true);
      await restore(verifier, input.owner, snapshot, source);
      request.signal.throwIfAborted();
    } finally {
      await verifier.destroy();
    }
    return Response.json({ snapshot });
  } catch {
    if (pending) await env.ARTIFACTS.delete(pending);
    // Command failures can include credentials or untrusted setup output.
    return Response.json({ stage }, { status: 409 });
  }
}
