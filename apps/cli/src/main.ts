#!/usr/bin/env node
import { executeSignedCodex } from "@legioncode/app-server/local-verified-codex";
import { homedir, tmpdir } from "node:os";
import { CloudCliError } from "./errors.js";
import { parseArgs, stripVTControlCharacters } from "node:util";
import { AppServerClientError, cloudDestination, executeCloudTurn, planCloudWorkers, hostedConversationScope, hostedConversationIdentity } from "@legioncode/sdk";
import { HostedSessionParamsSchema, RunIdSchema } from "@repo/platform-protocol";
import { manageSkills, localPrompt } from "./skills.js";
import { account, login, logout } from "./account.js";
import { inspectChats } from "./chats.js";
import { diagnose } from "./diagnose.js";
import { assignments, confirmCheckout, coordinate } from "./mixed.js";
import { follow, publicAnswer } from "./follow.js";

const help = `LegionCode Cloud · development
  legioncode login [--provider github|google]
  legioncode logout
  legioncode skills list [--json]
  legioncode skills add|update PATH/TO/SKILL.md
  legioncode skills show|remove NAME
  Use a saved skill in a quoted task such as '$personal:name review this change'.
  legioncode projects [--json]
  legioncode threads [--project owner/repo] [--json]
  legioncode read THREAD_ID [--json]
  legioncode exec --local --harness codex [--model ID] [--approve-for-me] [--json] "task"
  legioncode exec --mixed --parent THREAD_ID [--approve-for-me] [--json] -
  legioncode exec --cloud [--parent THREAD_ID] [--project owner/repo] [--env ID] [--provider ID] [--model ID] [--json] [--detach] "task"
  legioncode exec resume --cloud THREAD_ID "follow-up"
  legioncode watch THREAD_ID [--json]
  legioncode diagnose THREAD_ID [--json]  (latest saved Cloud turn, metadata only)

Local Codex uses the signed macOS CLI and ChatGPT login in this checkout.
It defaults to read-only. --approve-for-me opts into Codex automatic review and workspace writes.
Mixed runs a read-only local Codex child and a linked Cloud worker, then a local
Codex parent. Only the Cloud line goes to the hosted worker. Supply four lines:
  Start one local chat and one Cloud chat.
  Local: inspect the checkout
  Cloud: check the remote source
  Parent: compare their findings
Use - to read a prompt from stdin. New tasks use the selected Cloud project and
branch unless a project or published environment is specified. No local files
are uploaded. --detach returns after admission. Ctrl-C stops watching only.
Use watch to read the latest turn without submitting work. A follow-up starts a
new turn. Hosted execution currently supports --harness native.`;

class UsageError extends CloudCliError {}
let json = process.argv.slice(2).includes("--json");
let failure = "Unable to complete the Cloud request. Check the development service and account.";
function emit(event: Record<string, unknown>) {
  if (json) return console.log(JSON.stringify(event));
  if (event.type === "item.completed") return console.log((event.item as { text: string }).text);
  if (event.type === "thread") return console.log(event.thread_id, event.repository, event.status, event.title);
  if (event.type === "chat.message") return console.log(event.label, event.role, event.text);
  if (event.type === "project") return console.log(event.repository, event.branch, event.selected ? "(selected)" : "", event.environments);
  console.error(event.message ?? [event.type, event.thread_id, event.category, event.reason].filter(Boolean).join(" "));
}

async function promptOf(value: string) {
  if (value === "-" && process.stdin.isTTY) throw new UsageError("Pipe the task into stdin or supply a quoted prompt.");
  let text = value;
  if (value === "-") {
    process.stdin.setEncoding("utf8");
    text = "";
    for await (const chunk of process.stdin) {
      text += chunk;
      if (text.length > 64_000) throw new UsageError("The task exceeds 64,000 characters.");
    }
  }
  if (!text.trim() || text.length > 64_000) throw new UsageError("Provide a nonempty task up to 64,000 characters.");
  return text.trim();
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      mixed: { type: "boolean" }, local: { type: "boolean" }, "approve-for-me": { type: "boolean" },
      help: { type: "boolean", short: "h" }, cloud: { type: "boolean" }, json: { type: "boolean" },
      provider: { type: "string" }, model: { type: "string" }, harness: { type: "string" },
      parent: { type: "string" }, project: { type: "string" }, env: { type: "string" }, detach: { type: "boolean" },
    },
  });
  json = !!values.json;
  const [command, ...args] = positionals;
  if (values.help || !command) return console.log(help);
  const resume = command === "exec" && args[0] === "resume" && args.length > 1;
  if (resume) args.shift();
  const diagnostic = command === "diagnose";
  const watch = command === "watch" || diagnostic;
  const local = command === "exec" && values.local;
  const mixed = command === "exec" && values.mixed;
  const allowed = mixed ? ["mixed", "parent", "approve-for-me"] : local ? ["local", "harness", "model", "approve-for-me"] : command === "exec" ? ["cloud", "model", "provider", "harness", "detach", ...(resume ? [] : ["project", "env", "parent"])]
    : command === "login" ? ["provider"] : command === "threads" ? ["project"] : [];
  if (Object.keys(values).some(key => key !== "json" && !allowed.includes(key)) ||
      Object.values(values).some(value => typeof value === "string" && (!value.trim() || value.length > 256)))
    throw new UsageError("Invalid options for this command. See legioncode --help.");
  if (!args.length && (command === "login" || command === "logout")) {
    const provider = values.provider ?? "github";
    if (provider !== "github" && provider !== "google") throw new UsageError("Choose github or google for login.");
    if (command === "login") await login(provider);
    else await logout();
    return emit({ type: "account." + command, message: command === "login" ? "Signed in to development." : "Signed out." });
  }
  if (command === "skills") return manageSkills(args, json);
  if (local) {
    if (args.length !== 1 || resume || values.harness !== "codex") throw new UsageError("Expected exec --local --harness codex and one task.");
    const prompt = await localPrompt(await promptOf(args[0]!), !!values["approve-for-me"]);
    const controller = new AbortController();
    process.once("SIGINT", () => controller.abort());
    failure = "Could not confirm local Codex completion. Check the signed macOS Codex CLI, ChatGPT login and workspace before retrying.";
    await executeSignedCodex({ home: homedir(), protectedDirectory: tmpdir(), workspace: process.cwd(),
      signal: controller.signal, model: values.model, prompt, approveForMe: !!values["approve-for-me"],
      emit: event => emit(event.type === "item.completed"
        ? { ...event, item: { ...event.item, text: publicAnswer(event.item.text) } } : event) });
    return;
  }
  if (mixed && (!values.parent || resume)) throw new UsageError("Mixed execution needs a Cloud parent ID.");
  if (values.harness && values.harness !== "native")
    throw new UsageError("That harness has no hosted worker runtime. No task was started.");
  const listing = command === "projects" || command === "threads";
  const read = command === "read";
  if (!(listing && !args.length || (read || watch) && args.length === 1 ||
      command === "exec" && (values.cloud || mixed) && args.length === (resume ? 2 : 1)))
    throw new UsageError("Expected legioncode exec --cloud with one task. See legioncode --help.");
  const uuid = HostedSessionParamsSchema.shape.sessionId;
  if (((resume || watch || read) && !uuid.safeParse(args[0]).success) ||
      (values.parent && !uuid.safeParse(values.parent).success) ||
      (values.env && !uuid.safeParse(values.env).success)) throw new UsageError("Invalid Cloud thread or environment ID.");
  const prompt = read || listing || watch ? "" : await promptOf(args.at(-1)!);
  const tasks = mixed ? assignments(prompt) : undefined;
  const { client, owner } = await account();
  const signal = new AbortController();
  process.once("SIGINT", () => signal.abort());
  const active = () => !signal.signal.aborted;
  if (read || command === "threads")
    return inspectChats(client, owner, read ? args[0] : undefined, values.project, emit, signal.signal);
  const open = async () => {
    if (resume || watch) {
      const session = (await client.listSessions({ includeActivity: true })).find(item =>
        item.id === args[0] && item.userId === owner && !item.archivedAt);
      if (!session?.latestRunId || !session.threadId) throw new UsageError("No saved Cloud turn found for this account.");
      const runId = RunIdSchema.parse(session.latestRunId);
      if (resume && (session.activeRunId || session.waitingForInputTurnId || !session.lastTerminalTurnId ||
          !["idle", "completed", "failed"].includes(session.status)))
        throw new UsageError("This task is busy or needs attention. Open it before continuing.");
      return { session, runId, first: undefined };
    }
    const { workspaces } = await client.listHostedWorkspaces();
    const projects = workspaces.filter(row => row.workspace.userId === owner && row.workspace.status === "active");
    const config = (workspaceId: string) => client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true });
    const catalog = (listing || values.env) && projects[0] ? (await config(projects[0].workspace.id)).catalog : undefined;
    const environments = (id: string | null) => catalog?.environments.filter(entry =>
      entry.published && entry.snapshot?.repositories[0]?.id === id).map(entry => entry.id) ?? [];
    if (listing) {
      for (const row of projects) emit({ type: "project", repository: row.repository.fullName,
        branch: row.workspace.lastSelectedBranch, selected: row.selected, environments: environments(row.repository.providerRepoId) });
      return;
    }
    const parent = values.parent ? (await client.listSessions({ includeActivity: true })).find(item =>
      item.id === values.parent && item.userId === owner && !item.archivedAt && !item.dispatch &&
      item.workspaceId && item.repository) : undefined;
    if (values.parent && !parent) throw new UsageError("Choose an active parent project chat from legioncode threads.");
    const matches = projects.filter(row =>
      (!parent || (row.workspace.id === parent.workspaceId && row.repository.fullName === parent.repository)) &&
      (values.project ? row.repository.fullName === values.project : parent || values.env || row.selected) &&
      (!values.env || environments(row.repository.providerRepoId).includes(values.env)));
    if (matches.length !== 1) throw new UsageError("Choose one accessible project. Run legioncode projects.");
    const row = matches[0]!;
    const project = await config(row.workspace.id);
    if (!project.checkoutAuthority || project.workspaceId !== row.workspace.id || project.repository.id !== row.repository.id ||
        project.selectedBranch !== row.workspace.lastSelectedBranch || project.repository.fullName !== row.repository.fullName)
      throw new UsageError("Cloud checkout changed or is unavailable. Confirm your project.");
    if (tasks) {
      if (!parent || parent.activeRunId || parent.waitingForInputTurnId || !parent.lastTerminalTurnId)
        throw new UsageError("Select a settled parent chat.");
      confirmCheckout(project.repository.fullName, project.selectedBranch);
    }
    const worker = parent && planCloudWorkers({
      owner, source: { kind: "hosted", id: parent.id }, workspaceId: parent.workspaceId,
    }, project, [tasks?.cloud ?? prompt], undefined, values.env)[0];
    if (parent && !worker) throw new UsageError("Could not prepare the linked worker.");
    const dispatch = worker?.dispatch;
    const destination = dispatch?.destination ?? cloudDestination(project, values.env);
    const sessionId = worker?.sessionId ?? crypto.randomUUID();
    const runId = RunIdSchema.parse(dispatch?.runId ?? "run_" + crypto.randomUUID().replaceAll("-", ""));
    signal.signal.throwIfAborted();
    emit({ type: "thread.creating", thread_id: sessionId, repository: project.repository.fullName,
      branch: destination.branch, authority: destination.authority });
    failure = "Could not confirm chat creation. Check this thread in LegionCode before retrying.";
    const session = await client.createSession({ sessionId, runId, destination, mode: "build",
      ...(dispatch && { dispatch, title: "Cloud worker " + dispatch.worker }),
      repository: project.repository.fullName, workspaceId: project.workspaceId });
    if (session.id !== sessionId || session.userId !== owner || session.workspaceId !== project.workspaceId ||
        session.repository !== project.repository.fullName || session.archivedAt || session.dispatch?.requestId !== dispatch?.requestId ||
        session.dispatch?.source.id !== dispatch?.source.id) throw new Error();
    return { session, runId, worker, first: { workspaceId: project.workspaceId, branch: destination.branch,
      repositoryId: project.repository.id, providerRepoId: project.repository.providerRepoId } };
  };
  const target = await open();
  if (!target) return;
  const { session, runId, first } = target;
  if (!diagnostic) emit({ type: watch ? "thread.watching" : resume ? "thread.resumed" : "thread.started", thread_id: session.id });
  failure = "Could not confirm the latest turn. Check this thread before retrying.";
  const scope = async () => {
    if (watch || resume) {
      const saved = await client.getTurnScope({ sessionId: session.id, runId }, signal.signal);
      if (!saved) throw new UsageError("The chat has no confirmed turn yet. Do not resubmit automatically.");
      const identity = hostedConversationIdentity({ client, session, runId, enabled: true,
        binding: { accountId: owner, target: "cloud", generation: 0 } });
      const current = hostedConversationScope(identity, saved, await client.getSessionWorkspaceContext(session.id, runId));
      if (watch) return current;
      if (current.turnId !== session.lastTerminalTurnId) throw new UsageError("This task changed. Check the latest turn.");
    }
    const requestId = target.worker?.dispatch.requestId ?? crypto.randomUUID();
    emit({ type: "turn.submitting", message_id: requestId });
    return executeCloudTurn({ client, session, owner, runId, requestId, prompt: target.worker?.prompt ?? prompt, first, active,
      selection: { providerId: values.provider, modelId: values.model } });
  };
  const receipt = await scope();
  if (diagnostic) {
    failure = "Could not verify the complete saved event history.";
    return diagnose(client, receipt, signal.signal, json);
  }
  if (!watch) emit({ type: "turn.admitted", thread_id: session.id, turn_id: receipt.turnId });
  if (tasks) return coordinate(tasks, {
    emit, signal: signal.signal, parentId: values.parent!, approveForMe: !!values["approve-for-me"],
    cloud: report => follow(client, receipt, report, signal.signal),
  });
  if (!values.detach) await follow(client, receipt, emit, signal.signal);
}

main().catch(error => {
  const message = error instanceof CloudCliError
    ? stripVTControlCharacters(error.message) : error instanceof TypeError && "code" in error && String(error.code).startsWith("ERR_PARSE_ARGS")
      ? "Invalid command options. See legioncode --help." : failure;
  const diagnostic = error instanceof AppServerClientError ? [
    error.method, error.code, error.serverCode, error.serverError?.statusCode,
    error.serverError && "operationCode" in error.serverError && /^[A-Z0-9_]{1,80}$/u.test(error.serverError.operationCode ?? "")
      ? error.serverError.operationCode : undefined,
  ].filter(Boolean).join(" ") : "";
  const hint = diagnostic.includes("403 CLOUD_DESTINATION_ACCESS")
    ? "Check the branch and reconnect GitHub repository access in Settings → Git → Choose repository." : message;
  emit({ type: "error", message: diagnostic ? hint + " (" + diagnostic + ")" : message });
  process.exitCode = 1;
});
