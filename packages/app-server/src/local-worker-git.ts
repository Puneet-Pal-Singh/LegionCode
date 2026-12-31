import { WorkerShellCommandSchema } from "@repo/platform-protocol";
import type { GitCommandExecutionResult, GitCommandExecutor } from "@repo/git-service/executor";
import { provisionGitProject } from "@repo/git-service/project-provision";

type RunGit = (args: readonly string[]) => Promise<GitCommandExecutionResult>;
const denied = () => new Error("Unsupported private worker command");

export async function initializeWorkerGit(root: string, template: string, paths: readonly string[], run: RunGit) {
  const executor: GitCommandExecutor = {
    execute({ cwd, args, environment, stdin }) {
      if (cwd !== template || environment || stdin !== undefined || args[0] !== "init") throw denied();
      return run(args);
    },
  };
  await provisionGitProject({ source: { kind: "new" }, destination: root, template }, executor);
  async function required(args: string[]) {
    if ((await run(args)).exitCode !== 0) throw new Error("Private worker baseline unavailable");
  }
  // Stage the capture manifest only. Keep argv below Darwin's ARG_MAX.
  let batch: string[] = [];
  let bytes = 0;
  for (const path of paths) {
    bytes += Buffer.byteLength(path) + 1;
    if (bytes > 64 * 1024) {
      await required(["add", "--force", "--", ...batch]);
      batch = [];
      bytes = Buffer.byteLength(path) + 1;
    }
    batch.push(path);
  }
  if (batch.length) await required(["add", "--force", "--", ...batch]);
  await required(["commit", "--quiet", "--allow-empty", "-m", "Worker baseline"]);
}

const options = new Map([
  ["status", new Set(["--short", "--branch", "--porcelain", "--porcelain=v1", "-s", "-b", "-sb"])],
  ["diff", new Set(["--cached", "--staged", "--stat", "--name-only", "--name-status", "--check", "--no-color"])],
  ["show", new Set(["--oneline", "--stat", "--name-only", "--name-status", "--no-color", "--no-patch"])],
  ["log", new Set(["--oneline", "--stat", "--name-only", "--no-color", "--decorate"])],
]);

// Git has a different write capability from Bash. Never evaluate shell syntax
// with that capability or forward arbitrary Git flags, revisions or pathspecs.
type WorkerRequest = { kind: "git"; args: readonly string[] } | { kind: "bash"; command: string };

const readers = Object.freeze({
  cat: "/bin/cat", head: "/usr/bin/head", tail: "/usr/bin/tail",
  wc: "/usr/bin/wc", diff: "/usr/bin/diff", grep: "/usr/bin/grep",
});

export const privateWorkerCommands = Object.freeze({
  git: Object.freeze([...options.keys(), "add", "stage", "commit"]),
  readers: Object.freeze(Object.keys(readers)),
  history: "private-baseline-and-worker-commits",
} as const);

// The launcher permits Bash for its exec builtin. Construct the entire command
// from fixed binaries, bounded options and literal captured file names.
function reader(words: string[], files: ReadonlySet<string>): WorkerRequest {
  const name = words.shift();
  if (!name || !Object.hasOwn(readers, name)) throw denied();
  const binary = readers[name as keyof typeof readers];
  const args: string[] = [];
  if ((name === "head" || name === "tail") && words[0] === "-n") {
    if (!/^[1-9]\d{0,2}$/u.test(words[1] ?? "")) throw denied();
    args.push(...words.splice(0, 2));
  } else if (name === "wc" && words[0] === "-l") {
    args.push(words.shift()!);
  } else if (name === "grep") {
    if (words[0] === "-F") words.shift();
    const pattern = words.shift();
    if (!pattern || pattern.includes("'")) throw denied();
    args.push("-F", "-e", "'" + pattern + "'");
  }
  if (words[0] === "--") words.shift();
  if (!words.length || (name === "diff" && words.length !== 2) ||
      words.some(path => !files.has(path) || !/^[\w./-]+$/u.test(path))) throw denied();
  return { kind: "bash", command: ["exec", binary, ...args, ...words.map(path => "./" + path)].join(" ") };
}

export function parseWorkerCommand(command: string, files: ReadonlySet<string>): WorkerRequest {
  if (!WorkerShellCommandSchema.safeParse({ command }).success ||
      command.includes("\0") || Buffer.from(command).toString() !== command) throw denied();
  const text = command.trim();
  const tokens = text.match(/"[^"]*"|'[^']*'|[^\s'"]+/gu);
  if (!tokens || tokens.join(" ") !== text || /[\r\n]/u.test(text)) throw denied();
  const words = tokens.map(word => /^['"]/u.test(word) ? word.slice(1, -1) : word);
  if (words[0] !== "git") return reader(words, files);
  const [, verb, ...values] = words;
  if (!verb) throw denied();
  if (verb === "commit") {
    if (values.length !== 2 || values[0] !== "-m" || !values[1]?.trim()) throw denied();
    return { kind: "git", args: ["commit", "-m", values[1]] };
  }
  const add = verb === "add" || verb === "stage";
  const flags = options.get(verb);
  if (!add && !flags) throw denied();
  const args = [add ? "add" : verb];
  // Only private HEAD ancestry is eligible. Keep paths behind the separator.
  const revisions: string[] = [];
  const limit = verb === "diff" ? 2 : verb === "show" || verb === "log" ? 1 : 0;
  while (values.length && !add) {
    const arg = values[0]!;
    if (revisions.length < limit && /^HEAD(?:~[1-9]\d{0,2}|\^)?$/u.test(arg)) {
      revisions.push(values.shift()!);
    } else if (flags?.has(arg) || (verb === "log" && /^-(?:n)?[1-9]\d{0,2}$/u.test(arg))) {
      args.push(values.shift()!);
    } else if (verb === "log" && arg === "-n" && /^[1-9]\d{0,2}$/u.test(values[1] ?? "")) {
      args.push(...values.splice(0, 2));
    } else break;
  }
  if (verb === "show" && !revisions.length) revisions.push("HEAD");
  args.push(...revisions);
  if (values[0] === "--") values.shift();
  if ((add && !values.length) || values.some(path => !files.has(path))) throw denied();
  if (values.length) args.push("--", ...values);
  return { kind: "git", args };
}
