import { AgentDraftRequestSchema, AgentDraftResultSchema } from "@repo/shared-types";
import { runSafeCommand } from "../plugins/security/SafeCommand";
import type { Env } from "../index";

const unavailable = () => new Response(null, { status: 503 });

/** Never share the lease, filesystem, environment, or logs of a repository session. */
export async function handleAgentDraft(request: Request, env: Env): Promise<Response> {
  const parsed = AgentDraftRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  const input = parsed.data;
  const runId = "draft-" + crypto.randomUUID();
  const sandbox = env.Sandbox.getByName(runId);
  let cleanup: Promise<unknown> | undefined;
  const destroy = () => { cleanup ??= sandbox.destroy().catch(() => false); };
  request.signal.addEventListener("abort", destroy, { once: true });
  try {
    request.signal.throwIfAborted();
    // Provision the pinned CLI before writing any user material.
    const ready = await runSafeCommand(sandbox, {
      runId, toolName: "agent.prepare", command: "node",
      args: ["/opt/legioncode/agents/prepare.mjs", input.route.harness], timeoutMs: 125_000,
    }, ["node"]);
    if (ready.exitCode !== 0) return unavailable();
    request.signal.throwIfAborted();
    await sandbox.writeFile("/dev/shm/legion-agent-request", JSON.stringify(input));
    request.signal.throwIfAborted();
    // A prepared sandbox must still be running. Never recreate or retry it.
    const execution = await runSafeCommand(sandbox, {
      runId, toolName: "agent.draft", command: "node",
      args: ["/opt/legioncode/agents/run.mjs"], timeoutMs: 130_000, borrowedLease: true,
    }, ["node"]);
    if (execution.exitCode !== 0 || execution.stdout.length > 384_000 ||
        (input.apiKey && execution.stdout.includes(input.apiKey)))
      return unavailable();
    const result = AgentDraftResultSchema.safeParse(JSON.parse(execution.stdout));
    if (!result.success || result.data.route.harness !== input.route.harness ||
        result.data.route.provider !== input.route.provider ||
        ("modelId" in result.data ? result.data.modelId : undefined) !== input.task?.modelId) return unavailable();
    return Response.json(result.data, { headers: { "Cache-Control": "no-store" } });
  } catch {
    // Sandbox errors may include command output. Never forward them or retry a prompt.
    return unavailable();
  } finally {
    request.signal.removeEventListener("abort", destroy);
    destroy();
    await cleanup;
  }
}
