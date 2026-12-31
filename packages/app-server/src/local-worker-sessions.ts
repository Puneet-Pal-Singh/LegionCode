import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  opendirSync, readSync, realpathSync, rmdirSync, writeFileSync,
} from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { z } from "zod";
import {
  ArtifactIdSchema, DelegationIdSchema, EventIdSchema, LocalSubagentAssignmentSchema, RunAttemptIdSchema, RunIdSchema,
  ThreadIdSchema, TurnIdSchema, type TurnAdmission,
} from "@repo/platform-protocol";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";

// Per thread, context boundary and authority. Reserve room for every
// lifetime generation, including incomplete claims, without evicting fences.
const MAX_SESSIONS = 64;
const MAX_GENERATIONS = 32;
const MAX_ENTRIES = MAX_SESSIONS * MAX_GENERATIONS * 3;
const MAX_RECORD_BYTES = 8192;
const epoch = z.number().int().positive().max(MAX_GENERATIONS);
const lease = z.object({
  id: DelegationIdSchema, generation: epoch, token: z.string().uuid(),
  root: TurnIdSchema, attempt: RunAttemptIdSchema,
}).strict();
const checkpoint = lease.extend({
  delivery: z.object({
    kind: z.enum(["consumed", "transport_recovery"]),
    parentTerminal: EventIdSchema, artifactId: ArtifactIdSchema,
  }).strict(),
  bindingId: z.string().uuid(), delegationId: DelegationIdSchema,
  threadId: ThreadIdSchema, turnId: TurnIdSchema, runId: RunIdSchema, runAttemptId: RunAttemptIdSchema,
  name: LocalSubagentAssignmentSchema.shape.title,
  role: LocalSubagentAssignmentSchema.shape.role,
  effort: LocalSubagentAssignmentSchema.shape.reasoning_effort,
  remaining: z.object({
    steps: z.number().int().min(0).max(31), tools: z.number().int().min(0).max(48),
    output_tokens: z.number().int().min(0).max(65536), delegations: z.number().int().min(0).max(2),
  }).strict(),
});
export type WorkerCheckpoint = z.infer<typeof checkpoint>;
export type WorkerLease = z.infer<typeof lease>;

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function syncDirectory(path: string) {
  const fd = openSync(path, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function directory(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || stat.uid !== BigInt(process.geteuid!()) ||
      (stat.mode & 0o077n) !== 0n || realpathSync(path) !== path)
    throw new Error("Unsafe worker session directory");
  return stat;
}

// Each generation gets one exclusive claim and at most one immutable seal.
// A crash with an outstanding claim fences the old checkpoint permanently.
// The profile contains only references to canonical private child outcomes.
export function workerSessions(binding: LocalWorkspaceExecutionBinding, admission: TurnAdmission,
    authority: unknown, contextStart: TurnAdmission["turn"]["id"]) {
  const host = binding.workerCheckout;
  if (!host) throw new Error("Worker profile unavailable");
  const { storageDirectory: parent, anchor } = host;
  const { run, turn, runAttemptId } = admission;
  const scope = digest([run.userId, run.workspaceId, run.threadId, contextStart, run.workerId,
    run.providerId, run.modelId, run.permissionProfileId, run.mode, binding.workspace.grantedAt,
    binding.workspace.repositoryIdentity, binding.metadataIdentity, authority]);
  const path = join(parent, "worker-sessions-v2-" + scope);
  function checkParent() {
    binding.assertCurrent();
    const root = binding.filesystemRoot;
    if (!isAbsolute(parent) || !isAbsolute(root) || root === sep || parent === root ||
        parent.startsWith(root + sep) || root.startsWith(parent + sep)) throw new Error("Invalid worker profile");
    const stat = directory(parent);
    if (stat.dev.toString(16) !== anchor.device || stat.ino.toString(16) !== anchor.inode ||
        stat.birthtimeNs.toString(16) !== anchor.birthtimeNs) throw new Error("Worker profile changed");
  }
  let original: ReturnType<typeof directory> | undefined;
  function check() {
    checkParent();
    if (!original) {
      mkdirSync(path, { mode: 0o700, recursive: true });
      original = directory(path);
      syncDirectory(parent);
    }
    const stat = directory(path);
    if (stat.dev !== original.dev || stat.ino !== original.ino || stat.birthtimeNs !== original.birthtimeNs)
      throw new Error("Worker session directory changed");
  }
  function insert(name: string, value: unknown) {
    check();
    const bytes = Buffer.from(JSON.stringify(value));
    if (bytes.length > MAX_RECORD_BYTES) throw new Error("Worker session record exceeds limit");
    const fd = openSync(join(path, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      constants.O_NOFOLLOW, 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    syncDirectory(path);
  }
  function read<T>(name: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
    check();
    const fd = openSync(join(path, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.geteuid!() || stat.nlink !== 1 ||
          (stat.mode & 0o077) || !stat.size || stat.size > MAX_RECORD_BYTES)
        throw new Error("Invalid worker session record");
      const bytes = Buffer.alloc(stat.size + 1);
      if (readSync(fd, bytes, 0, bytes.length, 0) !== stat.size)
        throw new Error("Worker session record changed");
      return schema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, stat.size))));
    } finally { closeSync(fd); }
  }

  function inventory() {
    check();
    const latest = new Map<string, number>();
    const ready = new Set<string>();
    const folder = opendirSync(path);
    try {
      let count = 0;
      for (let item = folder.readSync(); item; item = folder.readSync()) {
        if (++count > MAX_ENTRIES) throw new Error("Worker session directory limit exceeded");
        const match = /^([a-f0-9]{64})\.([1-9]\d?)\.(lease|seal|ready)$/u.exec(item.name);
        if (!match || Number(match[2]) > MAX_GENERATIONS) throw new Error("Unexpected worker session entry");
        const hash = match[1]!;
        if (match[3] === "ready") ready.add(item.name);
        if (match[3] === "lease") latest.set(hash, Math.max(latest.get(hash) ?? 0, Number(match[2])));
        if (latest.size > MAX_SESSIONS) throw new Error("Worker session count exceeded");
      }
      return { latest, ready, count };
    } finally { folder.closeSync(); }
  }

  const key = (owner: WorkerLease) => digest(owner.id) + "." + owner.generation;
  function claim(id: WorkerLease["id"], prior?: WorkerCheckpoint) {
    const { latest, ready, count } = inventory();
    if (count + 3 > MAX_ENTRIES || (!prior && latest.size >= MAX_SESSIONS))
      throw new Error("Worker session storage full");
    if (prior && (prior.id !== id || prior.root === turn.id || latest.get(digest(id)) !== prior.generation ||
        !ready.has(key(prior) + ".ready") ||
        read(key(prior) + ".seal", checkpoint).token !== prior.token))
      throw new Error("Invalid worker predecessor");
    const owner = lease.parse({ id, generation: (prior?.generation ?? 0) + 1, token: randomUUID(),
      root: turn.id, attempt: runAttemptId });
    insert(key(owner) + ".lease", owner);
    return owner;
  }

  function list() {
    if (!existsSync(path)) return [];
    // Never authorize from a partial directory scan. A later unseen
    // lease could have consumed an otherwise valid checkpoint.
    const { latest, ready } = inventory();
    // A crash or failed rollback may leave a visible but unconfirmed marker.
    // Re-establish durability before exposing any observed checkpoint.
    syncDirectory(path);
    const saved: WorkerCheckpoint[] = [];
    for (const [hash, generation] of latest) {
      const prefix = hash + "." + generation;
      if (!ready.has(prefix + ".ready")) continue;
      directory(join(path, prefix + ".ready"));
      const owner = read(prefix + ".lease", lease);
      const record = read(prefix + ".seal", checkpoint);
      if (key(owner) !== prefix || key(record) !== prefix || record.token !== owner.token ||
          record.root !== owner.root || record.attempt !== owner.attempt) throw new Error("Worker lease mismatch");
      if (record.remaining.steps && record.remaining.output_tokens) saved.push(record);
    }
    return saved;
  }
  return {
    list() {
      try { return list(); }
      catch {
        // Damage or overflow disables restoration, not unrelated parent turns.
        console.error("Local worker session inventory unavailable. Continuations disabled.");
        return [];
      }
    },
    claim,
    seal(record: WorkerCheckpoint) {
      const saved = checkpoint.parse(record);
      const owner = read(key(saved) + ".lease", lease);
      if (owner.token !== saved.token || owner.root !== turn.id || owner.attempt !== runAttemptId ||
          saved.root !== turn.id || saved.attempt !== runAttemptId) throw new Error("Stale worker lease");
      insert(key(saved) + ".seal", saved);
      check();
      const marker = join(path, key(saved) + ".ready");
      mkdirSync(marker, { mode: 0o700 });
      try {
        syncDirectory(path);
      } catch (cause) {
        // Revoke only our own empty marker. Never retry an exclusive seal.
        try {
          check();
          rmdirSync(marker);
          syncDirectory(path);
        } catch (rollback) {
          throw new AggregateError([cause, rollback], "Worker checkpoint publication uncertain");
        }
        throw cause;
      }
    },
  };
}
