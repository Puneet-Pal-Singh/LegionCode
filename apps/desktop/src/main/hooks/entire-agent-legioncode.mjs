// Entire external agent protocol v1. This module is also installed as a
// standalone Node CLI. Keep it free of dependencies and Electron imports.
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, lstat, mkdir, open, readFile, realpath, rename, symlink, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";

const name = "legioncode";
const hooks = { "session-start": 1, "user-prompt-submit": 2, stop: 3 };
const maxBytes = 7 * 1024 * 1024; // Leave room for base64 under Entire's 10 MiB response limit.
const bin = join(homedir(), ".local", "bin", "entire-agent-legioncode");
const executable = join(dirname(bin), ".legioncode-entire.mjs");
const marker = "#!/usr/bin/env node\n// LegionCode Entire connector v1\n";
const requireValid = value => { if (!value) throw new Error("Invalid Entire integration state"); };
const missing = error => error?.code === "ENOENT";
const digest = value => createHash("sha256").update(value).digest("hex");

async function privateDirectory(dir, create) {
  if (create) await mkdir(dir, { mode: 0o700, recursive: true });
  const info = await lstat(dir);
  requireValid(info.isDirectory() && info.uid === process.getuid() &&
    !(info.mode & 0o022) && await realpath(dir) === dir);
}

async function atomicWrite(path, data, mode = 0o600) {
  const temp = path + "." + randomUUID();
  await writeFile(temp, data, { flag: "wx", mode });
  await rename(temp, path);
}

export async function installConnector(source) {
  await privateDirectory(dirname(bin), true);
  const contents = marker + source + "\nmain().catch(() => { console.error('LegionCode could not process the Entire request.'); process.exitCode = 1; });\n";
  for (const file of [bin, executable]) {
    try {
      const info = await lstat(file);
      if (file === bin) requireValid(info.isSymbolicLink() && await realpath(file) === executable);
      else requireValid(info.isFile() && info.uid === process.getuid() && info.size < 256000 &&
        (await readFile(file, "utf8")).startsWith(marker));
    } catch (error) { if (!missing(error)) throw error; }
  }
  if (!await connectorInstalled() || await readFile(executable, "utf8") !== contents)
    await atomicWrite(executable, contents, 0o700);
  try { await symlink(executable, bin); }
  catch (error) { if (error.code !== "EEXIST" || await realpath(bin) !== executable) throw error; }
}

export async function connectorInstalled() {
  try { return await realpath(bin) === executable && (await lstat(executable)).isFile(); }
  catch (error) { if (missing(error)) return false; throw error; }
}

async function scope(path, create = false) {
  const root = await realpath(path);
  const info = await lstat(root);
  requireValid(info.isDirectory());
  const key = digest(JSON.stringify([root, info.dev, info.ino]));
  const base = join(homedir(), ".legioncode", "entire");
  const dir = join(base, key);
  requireValid(!base.startsWith(root + sep) && !bin.startsWith(root + sep));
  if (create) {
    await privateDirectory(base, true);
    await privateDirectory(dir, true);
  }
  return { root, dir, grant: join(dir, "connection.json") };
}

async function identity(file, root) {
  const path = await realpath(file);
  const stat = await lstat(path);
  requireValid(isAbsolute(file) && stat.isFile() && !path.startsWith(root + sep) && !(stat.mode & 0o022));
  await access(path, constants.X_OK);
  return [path, stat.dev, stat.ino, stat.size, stat.mtimeMs];
}

async function installHooks(repo) {
  const { root, grant } = await scope(repo, true);
  for (const directory of (process.env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const file = join(directory, "entire");
    try {
      const entire = await identity(file, root);
      const node = await identity(process.execPath, root);
      const plugin = await identity(bin, root);
      await atomicWrite(grant, JSON.stringify({ entire, node, plugin }));
      return { hooks_installed: Object.keys(hooks).length };
    } catch (error) { if (!missing(error)) throw error; }
  }
  throw new Error("Entire not found");
}

export async function connection(repo) {
  const { root, dir, grant } = await scope(repo);
  try { await privateDirectory(dir, false); await lstat(grant); }
  catch (error) { if (missing(error)) return null; throw error; }
  const info = await lstat(grant);
  requireValid(info.isFile() && info.uid === process.getuid() && !(info.mode & 0o077) && info.size < 16384);
  const saved = JSON.parse(await readFile(grant, "utf8"));
  for (const [target, fingerprint] of [[saved.entire[0], saved.entire], [saved.node[0], saved.node], [bin, saved.plugin]]) {
    requireValid(JSON.stringify(await identity(target, root)) === JSON.stringify(fingerprint));
  }
  return {
    root, dir, entire: saved.entire[0],
    path: [dirname(bin), dirname(saved.node[0]), dirname(saved.entire[0]), "/usr/bin", "/bin"].join(delimiter),
  };
}

// A committed project setting alone cannot authorize data export. Recheck the
// local opt-in on every delivery, including after Entire has been disabled.
export async function activeConnection(repo) {
  const current = await connection(repo);
  if (!current) return null;
  const config = join(current.root, ".entire");
  async function settings(file) {
    const path = join(config, file);
    try {
      const info = await lstat(path);
      requireValid(info.isFile() && info.size < 262144 && await realpath(path) === path);
      return JSON.parse(await readFile(path, "utf8"));
    } catch (error) { if (missing(error)) return {}; throw error; }
  }
  const local = await settings("settings.local.json");
  if (local.external_agents !== true) return null;
  const enabled = local.enabled ?? (await settings("settings.json")).enabled;
  return enabled === true ? current : null;
}

export async function disconnect(repo) {
  const { dir, grant } = await scope(repo);
  try { await privateDirectory(dir, false); await unlink(grant); }
  catch (error) { if (!missing(error)) throw error; }
}

export function sessionFile(dir, id) {
  requireValid(typeof id === "string" && /^[a-zA-Z0-9_-]{1,160}$/u.test(id));
  return join(dir, id + ".jsonl");
}

export async function appendTranscript(dir, id, rows) {
  await privateDirectory(dir, false);
  const file = await open(sessionFile(dir, id), constants.O_NOFOLLOW | constants.O_APPEND |
    constants.O_CREAT | constants.O_WRONLY | constants.O_NONBLOCK, 0o600);
  try {
    const stat = await file.stat();
    const data = rows.map(row => JSON.stringify(row) + "\n").join("");
    requireValid(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() &&
      !(stat.mode & 0o077) && stat.size + Buffer.byteLength(data) <= maxBytes);
    if (data) await file.writeFile(data);
    return stat.size;
  } finally { await file.close(); }
}

async function transcript(dir, path) {
  requireValid(sessionFile(dir, basename(path, ".jsonl")) === path);
  await privateDirectory(dir, false);
  const handle = await open(path, constants.O_NOFOLLOW | constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    requireValid(stat.isFile() && stat.size <= maxBytes && stat.nlink === 1 &&
      stat.uid === process.getuid() && !(stat.mode & 0o077));
    return await handle.readFile();
  } finally { await handle.close(); }
}

async function stdin() {
  const chunks = [];
  let length = 0;
  for await (const chunk of process.stdin) {
    length += chunk.length;
    requireValid(length <= 10 * 1024 * 1024);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
const json = async () => JSON.parse((await stdin()).toString("utf8"));
function flag(key) {
  const index = process.argv.indexOf("--" + key);
  requireValid(index > 1 && process.argv[index + 1] !== undefined);
  return process.argv[index + 1];
}

async function dispatch(command) {
  if (command === "info") return {
    protocol_version: 1, name, type: "LegionCode", description: "LegionCode Desktop",
    protected_dirs: [], hook_names: Object.keys(hooks),
    capabilities: { hooks: true, transcript_analyzer: true },
  };
  if (command === "detect") return { present: await connectorInstalled() };
  const repo = process.env.ENTIRE_REPO_ROOT || process.cwd();
  const { root, dir } = await scope(repo);
  switch (command) {
    case "install-hooks": return installHooks(repo);
    case "uninstall-hooks": return disconnect(repo);
    case "are-hooks-installed": {
      try { await lstat(join(dir, "connection.json")); return { installed: true }; }
      catch (error) { if (missing(error)) return { installed: false }; throw error; }
    }
    case "parse-hook": {
      const hook = flag("hook");
      requireValid(Object.hasOwn(hooks, hook) && await activeConnection(repo));
      const { session_id, prompt, model, timestamp } = await json();
      return { type: hooks[hook], session_id, session_ref: sessionFile(dir, session_id), model, timestamp,
        ...(hook === "user-prompt-submit" ? { prompt } : {}) };
    }
    case "get-session-id": return { session_id: (await json()).session_id };
    case "get-session-dir": return { session_dir: (await scope(flag("repo-path"))).dir };
    case "resolve-session-file":
      requireValid(resolve(flag("session-dir")) === dir);
      return { session_file: sessionFile(dir, flag("session-id")) };
    case "read-session": {
      const { session_id, timestamp } = await json();
      const session_ref = sessionFile(dir, session_id);
      const rows = lines(await transcript(dir, session_ref));
      return { session_id, agent_name: name, repo_path: root, session_ref,
        start_time: rows[0]?.timestamp ?? timestamp, native_data: null,
        modified_files: files(rows), new_files: [], deleted_files: [] };
    }
    case "read-transcript": return transcript(dir, flag("session-ref"));
    case "get-transcript-position": return { position: lines(await transcript(dir, flag("path"))).length };
    case "extract-modified-files": {
      const rows = lines(await transcript(dir, flag("path")));
      return { files: files(rows.slice(offset())), current_position: rows.length };
    }
    case "extract-prompts":
      return { prompts: lines(await transcript(dir, flag("session-ref"))).slice(offset())
        .filter(row => row.type === "user").map(row => row.message.content) };
    case "chunk-transcript": {
      const size = Number(flag("max-size"));
      requireValid(Number.isSafeInteger(size) && size > 0);
      const data = await stdin();
      requireValid(data.length <= maxBytes && data.length / size <= 65536);
      const chunks = [];
      for (let i = 0; i < data.length; i += size) chunks.push(data.subarray(i, i + size).toString("base64"));
      return { chunks };
    }
    case "reassemble-transcript": return Buffer.concat((await json()).chunks.map(chunk => Buffer.from(chunk, "base64")));
    case "format-resume-command": return { command: "" };
    // Entire checkpoints are exports. They never overwrite a LegionCode thread.
    case "write-session": throw new Error("Import is unavailable");
    default: throw new Error("Unsupported operation");
  }
}

// Entire's JSONL checkpoints measure positions in complete records.
const lines = data => data.toString("utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
const files = rows => [...new Set(rows.flatMap(row => row.modified_files ?? []))];
function offset() {
  const value = Number(flag("offset"));
  requireValid(Number.isSafeInteger(value) && value >= 0);
  return value;
}

export async function main() {
  const result = await dispatch(process.argv[2]);
  if (result !== undefined) process.stdout.write(Buffer.isBuffer(result) ? result : JSON.stringify(result));
}
