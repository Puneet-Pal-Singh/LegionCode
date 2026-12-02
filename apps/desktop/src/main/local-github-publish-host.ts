import { spawn, type ChildProcess } from "node:child_process";
import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import {
  MAX_LOCAL_REVIEWED_COMMIT_PACK_BYTES,
  type LocalGitHubPublication,
  type LocalGitHubPublishHost,
  type LocalGitHubPublishTarget,
  type LocalGitHubPullRequest,
  type LocalGitHubRepository,
} from "./local-github-publish-operation";

const GITHUB = "github.com";
const GITHUB_API = "https://api.github.com/";
const API_OUTPUT_BYTES = 512 * 1024;
const GIT_OUTPUT_BYTES = 64 * 1024;
const COMMAND_TIMEOUT_MS = 30_000;
const GIT_NETWORK_TIMEOUT_MS = 90_000;
const CLOSE_GRACE_MS = 2_000;
const programPaths = "/usr/bin:/bin:/usr/sbin:/sbin";

const numericId = z.number().int().safe().positive();
const objectId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})(?![\s\S])/u);
const actorSchema = z.object({ id: numericId });
const repositorySchema = z.object({
  id: numericId,
  name: z.string(),
  owner: z.object({ login: z.string() }),
  default_branch: z.string().min(1),
  archived: z.boolean(),
  disabled: z.boolean(),
  permissions: z.object({ push: z.boolean() }).optional(),
});
const installationRepositoriesSchema = z.object({
  total_count: z.literal(1),
  repositories: z.tuple([repositorySchema]),
});
const refSchema = z.object({
  ref: z.string(),
  object: z.object({ type: z.literal("commit"), sha: objectId }),
});
const pullRequestRefSchema = z.object({
  ref: z.string(),
  sha: objectId,
  repo: z.object({ id: numericId }).nullable(),
});
const pullRequestSchema = z.object({
  number: numericId,
  html_url: z.string(),
  state: z.enum(["open", "closed"]),
  draft: z.boolean(),
  title: z.string(),
  body: z.string().nullable(),
  head: pullRequestRefSchema,
  base: pullRequestRefSchema,
});

export type LocalGitHubPublishHostOptions = Readonly<{
  gitExecutable: string;
  githubCliExecutable: string;
  scratchParent: string;
  homeDirectory: string;
  githubConfigDirectory?: string;
  /** Trusted issuer only. Mint one short-lived installation credential for the
   * approved numeric repository with Contents and Pull requests write. The
   * issuer owns revocation and must never lend a user or multi-repository token. */
  withInstallationCredential<T>(
    operationId: string,
    target: LocalGitHubPublishTarget,
    signal: AbortSignal,
    borrow: (token: string, credentialSignal: AbortSignal) => Promise<T>,
  ): Promise<T>;
}>;

type GitHubDestination = Readonly<Pick<LocalGitHubPublishTarget, "owner" | "name">>;
export type DesktopLocalGitHubPublishHost = LocalGitHubPublishHost & {
  inspectDestination(destination: GitHubDestination, signal: AbortSignal): Promise<LocalGitHubRepository>;
  /** Stop accepting operations and drain the original resources; false retains custody. */
  shutdown(): Promise<boolean>;
};

type Env = Readonly<Record<string, string>>;
type Command = Readonly<{
  cwd: string;
  env: Env;
  input?: string | Uint8Array;
  signal: AbortSignal;
  outputBytes?: number;
  timeoutMs?: number;
  requiresConfirmedCustody?: boolean;
}>;
type CommandResult = { code: number; stdout: Buffer };
type GitHubResponse = { status: number; body: unknown };

class LocalGitHubProcessClosureUnconfirmed extends Error {
  constructor() {
    super("The original GitHub publishing process did not close cleanly.");
    this.name = "LocalGitHubProcessClosureUnconfirmed";
  }
}

type DirectoryIdentity = Readonly<{ dev: bigint; ino: bigint }>;
type OriginalProcess = {
  child: ChildProcess;
  cwd: string;
  pipesClosed: boolean;
  closureUnconfirmed: boolean;
};

/** Fixed host commands for the Desktop publication operation, with no workspace paths. */
export async function createLocalGitHubPublishHost(
  options: LocalGitHubPublishHostOptions,
): Promise<DesktopLocalGitHubPublishHost> {
  const { gitExecutable, githubCliExecutable, scratchParent, homeDirectory, githubConfigDirectory } = options;
  await Promise.all([
    assertExecutable(gitExecutable),
    assertExecutable(githubCliExecutable),
    assertPrivateDirectory(scratchParent),
    assertDirectory(homeDirectory),
    ...(githubConfigDirectory === undefined ? [] : [assertDirectory(githubConfigDirectory)]),
  ]);
  const environment = Object.freeze({
    PATH: programPaths,
    HOME: homeDirectory,
    TMPDIR: scratchParent,
    LANG: "C",
    LC_ALL: "C",
    NO_COLOR: "1",
    GH_HOST: GITHUB,
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
    ...(githubConfigDirectory === undefined ? {} : { GH_CONFIG_DIR: githubConfigDirectory }),
  });
  const gitFlags = [
    "-c", "credential.helper=",
    "-c", "core.hooksPath=/dev/null",
    "-c", "protocol.allow=never",
    "-c", "protocol.https.allow=always",
    "-c", "http.followRedirects=false",
    "-c", "http.sslVerify=true",
    "-c", "core.fsmonitor=false",
    "-c", "maintenance.auto=false",
    "-c", "gc.auto=0",
  ];

  const lifetime = new AbortController();
  const originalProcesses = new Set<OriginalProcess>();
  const retainedScratch = new Map<string, DirectoryIdentity | null>();
  let publicationActive = false;
  let shutdownActive: Promise<boolean> | undefined;

  function reapClosedProcesses() {
    for (const original of originalProcesses) {
      if (original.pipesClosed && processGroupClosed(original.child.pid))
        originalProcesses.delete(original);
    }
  }

  function requireConfirmedCustody() {
    reapClosedProcesses();
    if (retainedScratch.size > 0 || [...originalProcesses].some((original) => original.closureUnconfirmed))
      throw new LocalGitHubProcessClosureUnconfirmed();
  }

  async function retireScratch(path: string, identity: DirectoryIdentity | null): Promise<void> {
    if (!identity || [...originalProcesses].some((original) => original.cwd === path)) return;
    await assertSameDirectory(path, identity);
    await rm(path, { recursive: true });
    retainedScratch.delete(path);
  }

  async function shutdown(): Promise<boolean> {
    if (shutdownActive) return shutdownActive;
    lifetime.abort();
    shutdownActive = (async () => {
      const deadline = performance.now() + CLOSE_GRACE_MS;
      do {
        reapClosedProcesses();
        if (!publicationActive) {
          for (const [path, identity] of retainedScratch) {
            try { await retireScratch(path, identity); } catch { /* Keep the original custody record. */ }
          }
          if (originalProcesses.size === 0 && retainedScratch.size === 0) return true;
        }
        await delay(50);
      } while (performance.now() < deadline);
      return false;
    })();
    try {
      return await shutdownActive;
    } finally {
      shutdownActive = undefined;
    }
  }

  function runOwned(executable: string, args: readonly string[], command: Command): Promise<CommandResult> {
    return runProcess(executable, args, {
      ...command,
      signal: AbortSignal.any([command.signal, lifetime.signal]),
    }, originalProcesses, requireConfirmedCustody);
  }

  async function githubRead(endpoint: string, env: Env, signal: AbortSignal): Promise<GitHubResponse> {
    const result = await runOwned(githubCliExecutable, [
      "api", "--include", "--hostname", GITHUB, "--method", "GET",
      "--header", "Accept: application/vnd.github+json", endpoint,
    ], { cwd: scratchParent, env, signal, outputBytes: API_OUTPUT_BYTES });
    return parseGitHubResponse(result);
  }

  async function withCurrentAccount<T>(
    signal: AbortSignal, operation: (env: Env, accountId: number) => Promise<T>,
  ): Promise<T> {
    await assertPrivateDirectory(scratchParent);
    const result = await runOwned(githubCliExecutable, ["auth", "token", "--hostname", GITHUB], {
      cwd: scratchParent, env: environment, signal, outputBytes: 2_048,
    });
    let token: string;
    try {
      token = requireSuccess(result).trim();
      if (!/^[A-Za-z0-9_.-]{8,1024}(?![\s\S])/u.test(token)) throw unavailable();
    } finally {
      result.stdout.fill(0);
    }
    // Pin the current account for these read-only requests.
    const env = Object.freeze({ ...environment, GH_TOKEN: token });
    const actor = actorSchema.parse(requireGitHubSuccess(await githubRead("user", env, signal)));
    signal.throwIfAborted();
    return operation(env, actor.id);
  }

  function withAccount<T>(
    target: LocalGitHubPublishTarget, signal: AbortSignal, operation: (env: Env) => Promise<T>,
  ): Promise<T> {
    validateTarget(target);
    return withCurrentAccount(signal, (env, accountId) => {
      if (accountId !== target.accountId) throw unavailable();
      return operation(env);
    });
  }

  async function readApprovedRepository(target: LocalGitHubPublishTarget, env: Env, signal: AbortSignal) {
    const repository = repositorySchema.parse(requireGitHubSuccess(await githubRead(repoEndpoint(target), env, signal)));
    if (repository.id !== target.repositoryId || repository.name !== target.name ||
        repository.owner.login !== target.owner) throw unavailable();
    return repository;
  }

  async function readRemoteRef(
    target: LocalGitHubPublishTarget, branch: string, env: Env, signal: AbortSignal,
  ): Promise<GitHubResponse> {
    return githubRead(repoEndpoint(target) + "/git/ref/heads/" + encodeURIComponent(validateBranch(branch)), env, signal);
  }

  function observedRef(value: unknown, branch: string): string {
    const ref = refSchema.parse(value);
    if (ref.ref !== "refs/heads/" + branch) throw unavailable();
    return ref.object.sha;
  }

  async function withPublication<T>(
    operationId: string,
    target: LocalGitHubPublishTarget,
    signal: AbortSignal,
    publish: (publication: LocalGitHubPublication, signal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    const ownerSignal = AbortSignal.any([signal, lifetime.signal]);
    ownerSignal.throwIfAborted();
    if (publicationActive) throw unavailable();
    publicationActive = true;
    try {
      reapClosedProcesses();
      for (const [path, identity] of retainedScratch) await retireScratch(path, identity);
      requireConfirmedCustody();
      return await withAccount(target, ownerSignal, async (env) => {
        if (!isWritable(await readApprovedRepository(target, env, ownerSignal))) throw unavailable();
        requireConfirmedCustody();
        const session = new AbortController();
        let used = false;
        try {
          return await options.withInstallationCredential(operationId, Object.freeze({ ...target }), ownerSignal, async (token, credentialSignal) => {
            if (used || !/^[A-Za-z0-9_.-]{8,1024}(?![\s\S])/u.test(token)) throw unavailable();
            used = true;
            const publicationSignal = AbortSignal.any([ownerSignal, session.signal, credentialSignal]);
            publicationSignal.throwIfAborted();
            const scoped = installationRepositoriesSchema.parse(await installationApi(
              "installation/repositories?per_page=2", token, publicationSignal,
            ));
            const repository = scoped.repositories[0];
            if (repository.id !== target.repositoryId || repository.name !== target.name ||
                repository.owner.login !== target.owner || repository.archived || repository.disabled)
              throw unavailable();

            try {
              return await publish({
                withScratch: (operation) => insideScratch(target, token, publicationSignal, operation),
                async createDraftPullRequest(input) {
                  requireConfirmedCustody();
                  return pullRequestSchema.parse(await installationApi(
                    repoEndpoint(target) + "/pulls", token, publicationSignal, {
                      title: input.title,
                      body: input.body,
                      head: validateBranch(input.headBranch),
                      base: validateBranch(input.baseBranch),
                      draft: true,
                    },
                  )).number;
                },
              }, publicationSignal);
            } finally {
              session.abort();
            }
          });
        } finally {
          session.abort();
        }
      });
    } finally {
      publicationActive = false;
    }
  }

  async function insideScratch(
    target: LocalGitHubPublishTarget, token: string, signal: AbortSignal,
    operation: Parameters<LocalGitHubPublication["withScratch"]>[0],
  ): Promise<void> {
    signal.throwIfAborted();
    const scratch = await mkdtemp(join(scratchParent, "reviewed-publish-"));
    let identity: DirectoryIdentity;
    try {
      identity = await assertPrivateDirectory(scratch);
    } catch (error) {
      retainedScratch.set(scratch, null);
      throw error;
    }
    let baseSha: string | undefined;
    let objectSha: string | undefined;
    const remote = ["https://" + GITHUB, target.owner, target.name + ".git"].join("/");
    const scratchEnv = Object.freeze({
      PATH: programPaths,
      HOME: scratch,
      TMPDIR: scratch,
      LANG: "C",
      LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CEILING_DIRECTORIES: scratchParent,
      GIT_TERMINAL_PROMPT: "0",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_NO_LAZY_FETCH: "1",
    });
    const networkEnv = Object.freeze({
      ...scratchEnv,
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http." + remote + ".extraHeader",
      GIT_CONFIG_VALUE_0: "Authorization: Basic " + Buffer.from("x-access-token:" + token).toString("base64"),
    });
    const gitBytes = async (args: readonly string[], input?: Uint8Array, network = false) => {
      await assertSameDirectory(scratch, identity);
      return requireCommandSuccess(await runOwned(gitExecutable, [...gitFlags, ...args], {
        cwd: scratch, env: network ? networkEnv : scratchEnv, signal, outputBytes: GIT_OUTPUT_BYTES,
        ...(input === undefined ? {} : { input }),
        ...(network ? { timeoutMs: GIT_NETWORK_TIMEOUT_MS, requiresConfirmedCustody: true } : {}),
      }));
    };
    const git = async (args: readonly string[], input?: Uint8Array, network = false) =>
      decode(await gitBytes(args, input, network));
    try {
      await operation({
        async fetchBase(base) {
          if (baseSha) throw unavailable();
          const expected = objectId.parse(base.sha);
          const format = expected.length === 40 ? "sha1" : "sha256";
          await git(["init", "--bare", "--template=", "--object-format=" + format]);
          await git([
            "fetch", "--quiet", "--depth=1", "--no-tags", "--no-auto-gc", "--no-write-fetch-head",
            "--recurse-submodules=no", "--",
            remote, "refs/heads/" + validateBranch(base.branch) + ":refs/legioncode/base",
          ], undefined, true);
          const observed = objectId.parse((await git(["rev-parse", "--verify", "refs/legioncode/base^{commit}"])).trim());
          if (observed === expected) baseSha = observed;
          return observed;
        },
        async materializeCommit({ pack, commitSha }) {
          const expected = objectId.parse(commitSha);
          if (!baseSha || objectSha || pack.byteLength > MAX_LOCAL_REVIEWED_COMMIT_PACK_BYTES)
            throw unavailable();
          await git(["index-pack", "--stdin", "--strict"], pack);
          const sha = objectId.parse((await git(["rev-parse", "--verify", expected + "^{commit}"])).trim());
          const rawCommit = await gitBytes(["cat-file", "commit", sha]);
          const headerEnd = rawCommit.indexOf("\n\n");
          if (headerEnd < 1) throw unavailable();
          const header = rawCommit.subarray(0, headerEnd).toString("latin1");
          const parentShas = header.split("\n").filter((line) => line.startsWith("parent "))
            .map((line) => objectId.parse(line.slice(7)));
          if (sha === expected && parentShas.length === 1 && parentShas[0] === baseSha) objectSha = sha;
          return { sha, parentShas };
        },
        async compareCreatePush({ headBranch, commitSha }) {
          if (!objectSha || objectSha !== commitSha ||
              !/^legioncode\/[a-z0-9][a-z0-9-]{0,62}(?![\s\S])/u.test(headBranch))
            throw unavailable();
          const ref = "refs/heads/" + headBranch;
          await git([
            "push", "--porcelain", "--no-verify", "--no-follow-tags",
            "--force-with-lease=" + ref + ":", "--", remote, objectSha + ":" + ref,
          ], undefined, true);
        },
      });
    } finally {
      reapClosedProcesses();
      retainedScratch.set(scratch, identity);
      await retireScratch(scratch, identity);
    }
  }

  return {
    shutdown,
    inspectDestination: (destination, signal) => withCurrentAccount(signal, async (env, accountId) => {
      const repository = repositorySchema.parse(requireGitHubSuccess(await githubRead(repoEndpoint(destination), env, signal)));
      if (repository.name.toLowerCase() !== destination.name.toLowerCase() ||
          repository.owner.login.toLowerCase() !== destination.owner.toLowerCase()) throw unavailable();
      const target = { accountId, repositoryId: repository.id, owner: repository.owner.login, name: repository.name };
      validateTarget(target);
      return { ...target, writable: isWritable(repository) };
    }),
    readRepository: (target, signal) => withAccount(target, signal, async (env) => {
      const repository = await readApprovedRepository(target, env, signal);
      return { ...target, writable: isWritable(repository) };
    }),
    readBranch: (target, branch, signal) => withAccount(target, signal, async (env) => {
      const repository = await readApprovedRepository(target, env, signal);
      const response = await readRemoteRef(target, branch, env, signal);
      if (response.status !== 404) return observedRef(requireGitHubSuccess(response), branch);
      // A private repository can mask authorization failures as a 404.
      if (repository.default_branch === branch) throw unavailable();
      const known = await readRemoteRef(target, repository.default_branch, env, signal);
      observedRef(requireGitHubSuccess(known), repository.default_branch);
      return null;
    }),
    withPublication,
    findPullRequests: (target, branches, signal) => withAccount(target, signal, async (env) => {
      const query = new URLSearchParams({
        state: "all",
        head: target.owner + ":" + validateBranch(branches.headBranch),
        base: validateBranch(branches.baseBranch),
        per_page: "2",
      });
      const response = await githubRead(repoEndpoint(target) + "/pulls?" + query, env, signal);
      return z.array(pullRequestSchema).max(2).parse(requireGitHubSuccess(response)).map(projectPullRequest);
    }),
    readPullRequest: (target, number, signal) => withAccount(target, signal, async (env) => {
      const response = await githubRead(repoEndpoint(target) + "/pulls/" + numericId.parse(number), env, signal);
      return projectPullRequest(pullRequestSchema.parse(requireGitHubSuccess(response)));
    }),
  };
}

function runProcess(
  executable: string, args: readonly string[], command: Command,
  originalProcesses: Set<OriginalProcess>, requireConfirmedCustody: () => void,
): Promise<CommandResult> {
  const { cwd, env, input, signal, outputBytes = GIT_OUTPUT_BYTES, timeoutMs = COMMAND_TIMEOUT_MS } = command;
  const inputBytes = typeof input === "string" ? Buffer.byteLength(input) : input?.byteLength ?? 0;
  if (inputBytes > MAX_LOCAL_REVIEWED_COMMIT_PACK_BYTES) return Promise.reject(unavailable());
  return assertExecutable(executable).then(() => {
    signal.throwIfAborted();
    if (command.requiresConfirmedCustody) requireConfirmedCustody();
    return new Promise((resolveCommand, rejectCommand) => {
      const child = spawn(executable, [...args], {
        cwd, env, shell: false, detached: true, windowsHide: true,
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
      const original: OriginalProcess = { child, cwd, pipesClosed: false, closureUnconfirmed: false };
      originalProcesses.add(original);
      const chunks: Buffer[] = [];
      let stdoutBytes = 0;
      let stderrBytes = 0;
      let failed = false;
      let delivered = false;
      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      const deadline = setTimeout(stop, timeoutMs);
      function settle(error: Error | null, code = 0) {
        if (delivered) return;
        delivered = true;
        clearTimeout(deadline);
        if (closeTimer) clearTimeout(closeTimer);
        signal.removeEventListener("abort", stop);
        if (error) rejectCommand(error);
        else resolveCommand({ code, stdout: Buffer.concat(chunks, stdoutBytes) });
        for (const chunk of chunks) chunk.fill(0);
        chunks.length = 0;
      }
      function retainUnconfirmed() {
        original.closureUnconfirmed = true;
        settle(new LocalGitHubProcessClosureUnconfirmed());
      }
      function stop() {
        if (failed || delivered) return;
        failed = true;
        original.closureUnconfirmed = true;
        // Do not signal a process-group ID after its original leader exited.
        if (child.pid && child.exitCode === null && child.signalCode === null) {
          try { process.kill(-child.pid, "SIGKILL"); } catch { /* Await the actual close below. */ }
        }
        closeTimer = setTimeout(retainUnconfirmed, CLOSE_GRACE_MS);
      }
      child.once("error", stop);
      child.stdout?.on("error", stop);
      child.stderr?.on("error", stop);
      child.stdin?.on("error", stop);
      child.stdout?.on("data", (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > outputBytes) stop();
        else if (!failed) chunks.push(chunk);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes > outputBytes) stop();
      });
      child.once("exit", () => {
        if (!processGroupClosed(child.pid)) original.closureUnconfirmed = true;
      });
      child.once("close", (code, terminationSignal) => {
        original.pipesClosed = true;
        if (!processGroupClosed(child.pid)) {
          retainUnconfirmed();
          return;
        }
        originalProcesses.delete(original);
        if (failed || terminationSignal !== null || code === null) settle(unavailable());
        else settle(null, code);
      });
      if (!child.stdout || !child.stderr || (input !== undefined && !child.stdin)) stop();
      signal.addEventListener("abort", stop, { once: true });
      if (signal.aborted) stop();
      if (!failed && input !== undefined) child.stdin?.end(input);
    });
  });
}

function processGroupClosed(pid: number | undefined): boolean {
  if (pid === undefined) return true;
  try {
    process.kill(-pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

async function installationApi(
  endpoint: string, token: string, signal: AbortSignal, payload?: object,
): Promise<unknown> {
  signal.throwIfAborted();
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  const response = await fetch(GITHUB_API + endpoint, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
      "User-Agent": "LegionCode-Desktop",
    },
    ...(body === undefined ? {} : { body }),
    redirect: "error",
    signal: AbortSignal.any([signal, AbortSignal.timeout(COMMAND_TIMEOUT_MS)]),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw unavailable();
  }
  const reader = response.body.getReader();
  try {
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      length += result.value.byteLength;
      if (length > API_OUTPUT_BYTES) throw unavailable();
      chunks.push(result.value);
    }
    return JSON.parse(decode(Buffer.concat(chunks, length))) as unknown;
  } finally {
    await reader.cancel();
  }
}

function parseGitHubResponse(result: CommandResult): GitHubResponse {
  const raw = decode(result.stdout);
  const headers = /^HTTP\/\d+(?:\.\d+)? (\d{3})[^\r\n]*(?:\r?\n[^\r\n]+)*\r?\n\r?\n/u.exec(raw);
  if (!headers) throw unavailable();
  const status = Number(headers[1]);
  if (status === 404 && result.code !== 0) return { status, body: null };
  if (result.code !== 0 || status < 200 || status >= 300) throw unavailable();
  return { status, body: JSON.parse(raw.slice(headers[0].length)) as unknown };
}

function requireGitHubSuccess(response: GitHubResponse): unknown {
  if (response.status < 200 || response.status >= 300) throw unavailable();
  return response.body;
}

function requireSuccess(result: CommandResult): string {
  return decode(requireCommandSuccess(result));
}

function requireCommandSuccess(result: CommandResult): Buffer {
  if (result.code !== 0) throw unavailable();
  return result.stdout;
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function projectPullRequest(pr: z.infer<typeof pullRequestSchema>): LocalGitHubPullRequest {
  return {
    number: pr.number,
    htmlUrl: pr.html_url,
    state: pr.state,
    draft: pr.draft,
    title: pr.title,
    body: pr.body ?? "",
    base: { repositoryId: pr.base.repo?.id ?? null, branch: pr.base.ref, sha: pr.base.sha },
    head: { repositoryId: pr.head.repo?.id ?? null, branch: pr.head.ref, sha: pr.head.sha },
  };
}

function isWritable(repository: z.infer<typeof repositorySchema>): boolean {
  return repository.permissions?.push === true && !repository.archived && !repository.disabled;
}

function repoEndpoint(target: GitHubDestination): string {
  validateDestination(target);
  return "repos/" + target.owner + "/" + target.name;
}

function validateTarget(target: LocalGitHubPublishTarget): void {
  numericId.parse(target.accountId);
  numericId.parse(target.repositoryId);
  validateDestination(target);
}

function validateDestination(target: GitHubDestination): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}(?![\s\S])/u.test(target.owner) ||
      !/^[A-Za-z0-9_.-]{1,100}(?![\s\S])/u.test(target.name) ||
      target.name === "." || target.name === "..") throw unavailable();
}

function validateBranch(branch: string): string {
  if (branch.length === 0 || branch.length > 240 || branch === "@" ||
      branch.startsWith("-") || branch.endsWith(".") || branch.includes("..") ||
      branch.includes("@{") || /[\u0000-\u0020\u007f~^:?*\[\\]/u.test(branch) ||
      branch.split("/").some((part) => !part || part.startsWith(".") || part.endsWith(".lock")))
    throw unavailable();
  return branch;
}

async function assertExecutable(path: string): Promise<void> {
  await assertCanonical(path);
  const stat = await lstat(path);
  if (!stat.isFile() || (stat.uid !== 0 && stat.uid !== process.getuid?.()) ||
      (stat.mode & 0o022) !== 0 || (stat.mode & 0o111) === 0) throw unavailable();
}

async function assertDirectory(path: string) {
  await assertCanonical(path);
  const stat = await lstat(path, { bigint: true });
  if (!stat.isDirectory()) throw unavailable();
  return stat;
}

async function assertPrivateDirectory(path: string) {
  const stat = await assertDirectory(path);
  const uid = process.getuid?.();
  if (uid === undefined || stat.uid !== BigInt(uid) || (stat.mode & 0o777n) !== 0o700n) throw unavailable();
  return stat;
}

async function assertSameDirectory(path: string, original: DirectoryIdentity): Promise<void> {
  const current = await assertPrivateDirectory(path);
  if (original.dev !== current.dev || original.ino !== current.ino) throw unavailable();
}

async function assertCanonical(path: string): Promise<void> {
  if (!isAbsolute(path) || path !== resolve(path) || path === "/" ||
      /[\u0000-\u001f\u007f]/u.test(path) || await realpath(path) !== path) throw unavailable();
}

function unavailable(): Error {
  return new Error("The approved GitHub operation could not be completed.");
}
