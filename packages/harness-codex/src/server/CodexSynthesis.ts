import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { PatchReviewError, pinHarnessExecutable } from "@repo/harness-core/server";
import {
  RuntimeCredentialReferenceSchema,
  type RuntimeCredentialReference,
} from "@repo/platform-protocol/private/runtime-credential-reference";
import {
  CodexAuthentication,
  codexApiKeyIdentityFingerprint,
  directConfigurationFingerprint,
} from "./CodexAuthentication.js";
import { runReadOnlyCodex } from "./DevicePatchReview.js";
import { codexRuntimePin } from "./runtime.js";

export interface CodexSynthesisInput {
  readonly purpose?: "synthesis" | "review";
  readonly executable: string;
  readonly modelId: string;
  readonly prompt: string;
  readonly signal: AbortSignal;
  readonly identityFingerprint: string;
  readonly reference: RuntimeCredentialReference;
  acquireKey(signal: AbortSignal): Promise<string>;
  assertCurrent(): Promise<void>;
  onStarted?(sessionId: string, turnId: string): Promise<void>;
  protect(input: { cwd: string; home: string; executable: string }): Promise<{
    args: readonly string[];
    url: string;
    close(): Promise<boolean>;
  }>;
}

// Reuse the writer's explicit API-key login protocol. The host must revalidate
// the captured connection and generation on every borrow and before delivery.
async function authentication(input: CodexSynthesisInput) {
  const reference = RuntimeCredentialReferenceSchema.parse(input.reference);
  if (reference.providerId !== "openai") throw new PatchReviewError("account");
  const { signal, identityFingerprint } = input;
  const current = async () => {
    signal.throwIfAborted();
    await input.assertCurrent();
    signal.throwIfAborted();
  };
  async function borrow() {
    await current();
    const key = await input.acquireKey(signal);
    await current();
    if (codexApiKeyIdentityFingerprint(key) !== identityFingerprint)
      throw new PatchReviewError("account");
    return key;
  }
  return new CodexAuthentication("api_key", identityFingerprint, {}, "openai", {
    connectionId: reference.connectionId, authOwnerGeneration: reference.ownerGeneration,
  }, {
    reference,
    connectionConfigFingerprint: directConfigurationFingerprint,
    keyMaterialSha256: createHash("sha256").update(await borrow()).digest("hex"),
    async assertCurrent(effect) {
      await current();
      return () => !signal.aborted && !effect.aborted;
    },
    async withKey(dispatch) {
      await dispatch(await borrow());
    },
  });
}

// The model receives only the authorized prompt. Both home and cwd are fresh,
// separate directories, and the native process has no workspace or profile grant.
export async function runCodexSynthesis(input: CodexSynthesisInput): Promise<string> {
  const { signal, modelId, prompt } = input;
  try {
    signal.throwIfAborted();
    if (process.platform !== "darwin" || process.arch !== "arm64")
      throw new PatchReviewError("runtime");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/u.test(modelId))
      throw new PatchReviewError("model");
    if (!prompt.trim() || prompt.length > 512_000) throw new Error();
    const pin = codexRuntimePin(process.platform, process.arch);
    const binary = await pinHarnessExecutable(input.executable, {
      size: pin.binarySize, sha256: pin.binarySha256,
    }, signal);
    const auth = await authentication(input);
    let result: string;
    let closed: boolean;
    const root = await mkdtemp(join(await realpath(tmpdir()), "codex-readonly-"));
    try {
      const cwd = join(root, "work");
      const home = join(root, "profile");
      await mkdir(cwd, { mode: 0o700 });
      await mkdir(home, { mode: 0o700 });
      const boundary = await input.protect({ cwd, home, executable: binary.path });
      try {
        if (boundary.args.at(-1) !== binary.path) throw new PatchReviewError("runtime");
        await binary.assertCurrent();
        signal.throwIfAborted();
        result = await runReadOnlyCodex("/usr/bin/sandbox-exec", cwd, {
          HOME: home, CODEX_HOME: home, TMPDIR: home, LANG: "en_US.UTF-8", PATH: "/usr/bin:/bin",
          HTTPS_PROXY: boundary.url, https_proxy: boundary.url,
        }, modelId, prompt, signal, {
          auth, sandboxArgs: boundary.args, purpose: input.purpose ?? "synthesis",
          async assertProcess(pid) {
            // sandbox-exec readiness alone does not prove which image owns the pipe.
            const { stdout } = await promisify(execFile)(
              "/bin/ps", ["-ww", "-p", String(pid), "-o", "pgid=", "-o", "comm="],
              { env: { LC_ALL: "C" }, timeout: 1500, maxBuffer: 8192, signal },
            );
            const match = /^\s*(\d+)\s+(.+)\n?$/.exec(stdout);
            if (!match || Number(match[1]) !== pid || match[2] !== binary.path)
              throw new PatchReviewError("runtime");
            await binary.assertCurrent();
          },
        }, input.onStarted);
      } finally {
        closed = await boundary.close();
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
    if (!closed) throw new PatchReviewError("runtime");
    await input.assertCurrent();
    signal.throwIfAborted();
    return result;
  } catch (error) {
    if (signal.aborted) throw new DOMException("Codex request cancelled", "AbortError");
    if (error instanceof PatchReviewError) throw error;
    throw new Error("Read-only Codex request failed");
  }
}
