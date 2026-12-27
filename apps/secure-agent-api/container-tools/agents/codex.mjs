import { createHash } from "node:crypto";
import { mkdtemp, open, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { withCodexText } from "./codex-text.mjs";
import { model, models, text, withProcess } from "./native.mjs";

// Linux x64 release in prepare.mjs and harness-codex/runtime-manifest.json.
const version = "0.167.0";
const sha256 = "cdcb45aaa01d0f14e298985e09465aebccd47f64ecd298aea44814af7b62bbda";
const identifier = z.string().min(1).max(256).regex(/^[!-~]+$/);
const args = ["app-server", ...[
  'model_provider="openai"', 'cli_auth_credentials_store="ephemeral"', 'forced_login_method="api"',
  'web_search="disabled"', "features.shell_tool=false", "features.unified_exec=false",
  "features.multi_agent=false", "features.apps=false", "features.plugins=false",
  "features.goals=false", "features.view_image=false",
].flatMap((setting) => ["-c", setting])];

function requireValid(condition) {
  if (!condition) throw new Error("Unverified Codex response");
}

// Bound bytes before decoding, including an unterminated line and ignored deltas.
async function* frames(child, signal) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let remaining = 16 * 1024 * 1024;
  let count = 0;
  let pending = "";
  for await (const chunk of child.stdout) {
    signal.throwIfAborted();
    remaining -= chunk.length;
    requireValid(remaining >= 0);
    const parts = decoder.decode(chunk, { stream: true }).split("\n");
    parts[0] = pending + parts[0];
    pending = parts.pop();
    requireValid(pending.length <= 4_194_304);
    for (const line of parts) {
      requireValid(++count <= 32768 && line.length <= 4_194_304);
      const frame = JSON.parse(line);
      requireValid(frame && typeof frame === "object" && !Array.isArray(frame) && !("error" in frame));
      // No server-initiated requests (including approvals) on this text-only route.
      if ("id" in frame) {
        requireValid(Number.isSafeInteger(frame.id) && "result" in frame && !("method" in frame) && !("params" in frame));
      } else {
        requireValid(typeof frame.method === "string" && !("result" in frame));
      }
      yield frame;
    }
  }
  throw new Error("Codex stream closed");
}

export async function codex(input) {
  const { signal, apiKey, cwd } = input;
  const task = input.task && Object.freeze({ ...input.task });
  signal.throwIfAborted();
  requireValid(input.harness === "codex" && input.provider === "openai" && !task?.publicFree &&
    typeof apiKey === "string" && apiKey.length <= 65536 && /^[^\s"{}[\]\\\p{Cc}]+$/u.test(apiKey));
  if (task) {
    model.shape.id.parse(task.modelId);
    z.string().min(1).max(32000).parse(task.prompt);
  }
  const binary = await open(input.executable, "r");
  try {
    const stat = await binary.stat();
    requireValid(stat.isFile() && stat.size === 320575976);
    const hash = createHash("sha256");
    for await (const chunk of binary.createReadStream({ autoClose: false, signal })) hash.update(chunk);
    requireValid(hash.digest("hex") === sha256);
    // Execute the verified inode even if the preparation symlink is replaced.
    const executable = "/proc/" + process.pid + "/fd/" + binary.fd;
    const home = await mkdtemp(join(input.env.HOME, "codex-"));
    try {
      const env = { HOME: home, CODEX_HOME: home, PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" };
      const result = await withCodexText({ apiKey, task, signal }, ({ base, capability, signal, authorize }) =>
        withProcess({ signal, executable, cwd, env }, [...args, "-c", "openai_base_url=" + JSON.stringify(base)], {},
          (child) => session(child, { signal, capability, task, cwd, home, authorize })));
      signal.throwIfAborted();
      return result;
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  } catch {
    signal.throwIfAborted();
    throw new Error("Codex session failed");
  } finally {
    await binary.close();
  }
}

async function session(child, { signal, capability, task, cwd, home, authorize }) {
  const stream = frames(child, signal);
  let id = 0;
  const write = (frame) => {
    signal.throwIfAborted();
    requireValid(child.stdin.writable);
    child.stdin.write(JSON.stringify(frame) + "\n");
  };
  const next = async () => {
    for (;;) {
      const { value: frame } = await stream.next();
      signal.throwIfAborted();
      if (frame.method === "remoteControl/status/changed" && frame.params?.status === "disabled") continue;
      if (frame.method === "account/rateLimits/updated") continue;
      return frame;
    }
  };
  const request = async (method, params, early) => {
    write({ id: ++id, method, params });
    for (;;) {
      const frame = await next();
      if (frame.id === id) return frame.result;
      requireValid(!("id" in frame) && early && early.length < 128);
      early.push(frame);
    }
  };

  const init = await request("initialize", {
    clientInfo: { name: "legioncode", version: "0.1.0" }, capabilities: { experimentalApi: false },
  });
  requireValid(init.userAgent.startsWith("legioncode/" + version + " ") && init.codexHome === home &&
    init.platformFamily === "unix" && init.platformOs === "linux");
  write({ method: "initialized" });
  const readAccount = async () => {
    const result = await request("account/read", { refreshToken: false });
    requireValid(result.requiresOpenaiAuth === true && result.workspaceRouting == null);
    return result.account;
  };
  requireValid(await readAccount() === null);
  const login = await request("account/login/start", { type: "apiKey", apiKey: capability });
  requireValid(login.type === "apiKey");
  const completed = await next();
  requireValid(completed.method === "account/login/completed" && completed.params.loginId === null &&
    completed.params.success === true && completed.params.error == null);
  const updated = await next();
  requireValid(updated.method === "account/updated" && updated.params.authMode === "apikey" &&
    updated.params.planType === null);
  requireValid((await readAccount())?.type === "apiKey");

  const rows = [];
  const cursors = new Set();
  let cursor = null;
  do {
    const page = await request("model/list", { cursor, limit: 100, includeHidden: false });
    requireValid(Array.isArray(page.data) && page.data.length <= 100 && rows.length + page.data.length <= 2000);
    for (const item of page.data) {
      requireValid(item.hidden === false && item.id === item.model);
      rows.push({ id: item.model, label: item.displayName || item.model });
    }
    cursor = page.nextCursor;
    if (cursor !== null) {
      requireValid(page.data.length && !cursors.has(cursor) && cursors.size < 64);
      cursors.add(z.string().min(1).max(4096).parse(cursor));
    }
  } while (cursor !== null);
  const catalog = models(rows, { task });
  if (!task) return catalog;

  const { modelId, prompt } = task;
  const early = [];
  const started = await request("thread/start", {
    model: modelId, modelProvider: "openai", cwd, ephemeral: true,
    approvalPolicy: "never", sandbox: "read-only",
  }, early);
  const thread = started.thread;
  const threadId = identifier.parse(thread.id);
  requireValid(thread.ephemeral === true && thread.cliVersion === version && thread.cwd === cwd &&
    started.cwd === cwd && thread.model === modelId && started.model === modelId &&
    thread.modelProvider === "openai" && started.modelProvider === "openai" &&
    started.approvalPolicy === "never" && started.sandbox.type === "readOnly" &&
    started.sandbox.networkAccess === false && started.serviceTier == null);
  const threadNotice = early.shift() ?? await next();
  const announced = threadNotice.params?.thread;
  requireValid(!early.length && threadNotice.method === "thread/started" && announced?.id === threadId &&
    announced.model === modelId && announced.modelProvider === "openai" && announced.ephemeral === true);
  authorize();
  const { turn } = await request("turn/start", { threadId, model: modelId,
    input: [{ type: "text", text: prompt, text_elements: [] }] }, early);
  const turnId = identifier.parse(turn.id);
  requireValid(turn.status === "inProgress" && turn.error == null);
  const seen = new Set();
  let turnStarted = false;
  let output;
  for (;;) {
    const { method, params } = early.shift() ?? await next();
    requireValid(params?.threadId === threadId);
    if (method === "thread/status/changed") {
      requireValid(["idle", "active"].includes(params.status.type) &&
        (!params.status.activeFlags || params.status.activeFlags.length === 0));
      continue;
    }
    if (method === "turn/started" || method === "turn/completed") {
      requireValid(params.turn.id === turnId && params.turn.error == null);
      if (method === "turn/started") {
        requireValid(!turnStarted && params.turn.status === "inProgress");
        turnStarted = true;
        continue;
      }
      requireValid(turnStarted && params.turn.status === "completed" && output !== undefined && early.length === 0);
      return { output };
    }
    requireValid(params.turnId === turnId);
    if (["thread/tokenUsage/updated", "item/agentMessage/delta", "item/reasoning/summaryTextDelta",
      "item/reasoning/summaryPartAdded", "item/reasoning/textDelta"].includes(method)) continue;
    requireValid(turnStarted);
    requireValid(method === "item/started" || method === "item/completed");
    const { item } = params;
    requireValid(["agentMessage", "userMessage", "reasoning"].includes(item.type));
    if (method === "item/started") continue;
    const itemId = identifier.parse(item.id);
    requireValid(!seen.has(itemId));
    seen.add(itemId);
    if (item.type === "agentMessage" && item.phase !== "commentary") {
      requireValid(output === undefined && (item.phase == null || item.phase === "final_answer"));
      output = text.parse(item.text);
    }
  }
}
