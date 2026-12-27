import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { model } from "./native.mjs";
import { codex } from "./codex.mjs";
import { claude } from "./claude.mjs";
import { opencode } from "./opencode.mjs";
import { antigravity } from "./antigravity.mjs";

// Runs once, in a private disposable sandbox. The host owns the profile and the
// fixed executable. Neither source-repository credentials nor a checkout enter it.
const registry = { codex, claude, opencode, antigravity };
const route = z.discriminatedUnion("harness", [
  z.object({ harness: z.literal("codex"), provider: z.literal("openai") }),
  z.object({ harness: z.literal("claude"), provider: z.literal("anthropic") }),
  z.object({ harness: z.literal("opencode"), provider: z.enum(["openai", "opencode-go", "opencode-zen"]) }),
  z.object({ harness: z.literal("antigravity"), provider: z.literal("google") }),
]);
const request = z.object({
  apiKey: z.string().min(1).max(65536).regex(/^[^\s"{}[\]\\\p{Cc}]+$/u).optional(),
  route,
  task: z.object({ modelId: model.shape.id, prompt: z.string().trim().min(1).max(32_000),
    publicFree: z.literal(true).optional() }).strict().optional(),
}).strict().refine(({ route, task, apiKey }) => route.provider === "opencode-zen"
  ? apiKey === undefined && (!task || task.publicFree === true)
  : !!apiKey && !task?.publicFree);

async function run() {
  // The private sandbox supplies one memory-backed file. Do not expose the
  // prompt or key via command arguments, inherited environment, or shell history.
  const file = "/dev/shm/legion-agent-request";
  const raw = await readFile(file, "utf8");
  await rm(file);
  const input = request.parse(JSON.parse(raw));
  const home = await mkdtemp("/tmp/agent-profile-");
  const cwd = join(home, "work");
  try {
    await mkdir(cwd, { mode: 0o700 });
    const result = await registry[input.route.harness]({
      ...input.route, apiKey: input.apiKey, task: input.task,
      signal: AbortSignal.timeout(120_000), cwd, executable: "/tmp/legion-agent",
      env: { HOME: home, PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C.UTF-8" },
    });
    const payload = JSON.stringify({ ...result, route: input.route, modelId: input.task?.modelId });
    if ((input.apiKey && payload.includes(input.apiKey)) || Buffer.byteLength(payload) > 384_000)
      throw new Error("Unsafe result");
    return payload;
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

try {
  process.stdout.write(await run(), () => process.exit(0));
} catch {
  // SDK errors can contain the original request or authorization headers.
  process.exit(1);
}
