import { getSandbox } from "@cloudflare/sandbox";
import { AgentDraftRequestSchema, AgentDraftResultSchema } from "@repo/worker-protocol/private/agent-draft";
import type { Env } from "../index";

const unavailable = () => new Response(null, { status: 503 });

/** Never share the lease, filesystem, environment, or logs of a repository session. */
export async function handleAgentDraft(request: Request, env: Env): Promise<Response> {
  const parsed = AgentDraftRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response(null, { status: 400 });
  const input = parsed.data;
  const sandbox = getSandbox(env.Sandbox, "draft-" + crypto.randomUUID(), { sleepAfter: "5m" });
  let cleanup: Promise<unknown> | undefined;
  const destroy = () => { cleanup ??= sandbox.destroy().catch(() => false); };
  request.signal.addEventListener("abort", destroy, { once: true });
  try {
    request.signal.throwIfAborted();
    // Only this fixed enum is interpolated. Provision before sending any user data.
    const ready = await sandbox.exec(
      "node /opt/legioncode/agents/prepare.mjs " + input.route.harness, { timeout: 125_000 },
    );
    if (!ready.success) return unavailable();
    request.signal.throwIfAborted();
    await sandbox.writeFile("/dev/shm/legion-agent-request", JSON.stringify(input));
    request.signal.throwIfAborted();
    const execution = await sandbox.exec("node /opt/legioncode/agents/run.mjs", { timeout: 130_000 });
    if (!execution.success || execution.stdout.length > 384_000 || execution.stdout.includes(input.apiKey))
      return unavailable();
    const result = AgentDraftResultSchema.safeParse(JSON.parse(execution.stdout));
    if (!result.success || ("output" in result.data) !== Boolean(input.task)) return unavailable();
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
