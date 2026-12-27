import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { z } from "zod";

export const model = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,191}$/),
  label: z.string().min(1).max(256),
  publicFree: z.literal(true).optional(),
});
export const text = z.string().trim().min(1).max(96_000);

export function models(rows, input) {
  const catalog = z.array(model).min(1).max(2000).parse(rows);
  if (new Set(catalog.map(({ id }) => id)).size !== catalog.length)
    throw new Error("Ambiguous catalog");
  if (input.task && !catalog.some(({ id }) => id === input.task.modelId))
    throw new Error("Model unavailable");
  return { models: catalog };
}

export async function withProcess(input, args, env, use) {
  input.signal.throwIfAborted();
  const child = spawn(input.executable, args, {
    cwd: input.cwd, env: { ...input.env, ...env }, stdio: ["pipe", "pipe", "ignore"],
  });
  const exit = new Promise((resolve) => child.once("close", resolve));
  child.stdin.on("error", () => child.kill("SIGKILL"));
  const abort = () => child.kill("SIGKILL");
  input.signal.addEventListener("abort", abort, { once: true });
  try {
    await once(child, "spawn");
    return await use(child);
  } finally {
    input.signal.removeEventListener("abort", abort);
    child.stdin.end();
    if (child.exitCode === null && !child.signalCode) abort();
    await exit;
  }
}

export function lines(child) {
  return createInterface({ input: child.stdout, crlfDelay: Infinity });
}
