import type { RunEngineDependencies } from "@legioncode/execution-engine/runtime";
import type { NativeProviderBindingScope } from "@repo/persistence";
import { RunAttemptIdSchema, ThreadIdSchema, ToolCallIdSchema, TurnIdSchema, runIdFromTurnId } from "@repo/platform-protocol";
import type { Env } from "../../types/ai";
import { readWriterStatus } from "./HostedWriterStatus";
import { dispatchHostedWriter } from "./HostedWriterDispatch";
import { writerOptions, type WriterOption, type WriterProject } from "./HostedWriterCatalog";

type Request = Extract<Parameters<NonNullable<RunEngineDependencies["hostedTeam"]>>[0],
  { type: "task_writer_models" | "task_write" | "task_writer_status" }>;

async function digest(parts: readonly unknown[]) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(hash), n => n.toString(16).padStart(2, "0")).join("");
}

function label({ target }: WriterOption) {
  return target.harness === "native" ? "Native BYOK · " + target.providerId : target.harness;
}

// One catalog per claimed lead attempt. A model can select only a route
// observed in that attempt. Its handle includes the private account revision.
export function createWriterTools(env: Env, claim: NativeProviderBindingScope, project: WriterProject) {
  const routes = new Map<string, WriterOption>();
  const started = new Set<string>();
  let discoveries = 0;
  let reads = 0;
  const handle = (option: WriterOption) => digest(["writer/v1", claim, project, option]);
  const destination = (route: string) => {
    const option = routes.get(route);
    if (!option || started.size >= 4) return;
    return [label(option), option.target.modelId, project.repository,
      project.branch + " @ " + project.baseCommit.slice(0, 12), "route " + route.slice(0, 12)].join(" · ");
  };

  async function execute(request: Request, signal: AbortSignal) {
    signal.throwIfAborted();
    if (request.type === "task_writer_status") {
      if (++reads > 8) return JSON.stringify({ state: "read_limit" });
      // Only the internal gateway may attach a call ID after consuming approval.
      const approved = "toolCallId" in request ? ToolCallIdSchema.parse(request.toolCallId) : undefined;
      const status = await readWriterStatus(env, claim, project, request.childSessionId, signal, approved);
      signal.throwIfAborted();
      return JSON.stringify(status);
    }
    if (request.type === "task_writer_models") {
      if (++discoveries > 8 || started.size >= 4) return JSON.stringify({ unavailable: "writer_limit" });
      const options = await writerOptions(env, claim, project, request, signal);
      const models = await Promise.all(options.map(async option => {
        const route = await handle(option);
        routes.set(route, option);
        return { route, source: label(option), modelId: option.target.modelId };
      }));
      return JSON.stringify(models.length ? { models, repository: project.repository, branch: project.branch, baseCommit: project.baseCommit }
        : { models, unavailable: "No unambiguous writable destination for this provider, repository and account. Do not substitute another." });
    }
    const { route, prompt } = request;
    const option = routes.get(route);
    if (!option || !destination(route)) throw new Error("No authorized writer route.");
    const { target } = option;
    const fresh = await writerOptions(env, claim, project, {
      harness: target.harness, providerId: target.harness === "native" ? target.providerId : undefined,
      modelId: target.modelId,
    }, signal);
    if (fresh.length !== 1 || !fresh[0] || await handle(fresh[0]) !== route)
      return JSON.stringify({ state: "blocked", reason: "Writer destination changed. Request fresh approval." });

    // Reissued tool IDs must not buy a second identical task. The durable
    // session reservation is the final fence across processes and restarts.
    const key = await digest(["writer-child/v1", claim.runAttemptId, route, prompt]);
    const childSessionId = `${key.slice(0, 8)}-${key.slice(8, 12)}-8${key.slice(13, 16)}-a${key.slice(17, 20)}-${key.slice(20, 32)}`;
    signal.throwIfAborted();
    if (started.has(childSessionId) || started.size >= 4)
      return JSON.stringify({ state: "blocked", reason: "Duplicate or writer limit. Inspect existing child chats." });
    started.add(childSessionId);
    try {
      const result = await dispatchHostedWriter(env, claim, { ...project, childSessionId, target, prompt }, signal);
      const turnId = TurnIdSchema.parse(result.turnId);
      if (result.sessionId !== childSessionId || result.threadId === claim.threadId ||
          result.runId === claim.runId || result.runAttemptId === claim.runAttemptId ||
          runIdFromTurnId(turnId) !== result.runId) throw new Error("Wrong writer receipt.");
      return JSON.stringify({ state: "admitted", childSessionId, runId: result.runId, turnId,
        threadId: ThreadIdSchema.parse(result.threadId), runAttemptId: RunAttemptIdSchema.parse(result.runAttemptId),
        instruction: "Admission only. Use task_writer_status for progress. Review approvals and changes in the child chat." });
    } catch {
      signal.throwIfAborted();
      return JSON.stringify({ state: "unconfirmed", childSessionId, instruction: "Check this child before doing anything else. Do not relaunch." });
    }
  }
  return { destination, execute };
}
