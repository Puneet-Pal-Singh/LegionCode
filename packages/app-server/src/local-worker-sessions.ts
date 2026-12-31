import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readdirSync, readFileSync, realpathSync, writeFileSync,
} from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { z } from "zod";
import {
  ArtifactIdSchema, DelegationIdSchema, EventIdSchema, LocalSubagentAssignmentSchema, RunAttemptIdSchema, RunIdSchema,
  ThreadIdSchema, TurnIdSchema, type TurnAdmission,
} from "@repo/platform-protocol";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";

const epoch = z.number().int().positive().max(32);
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
    }
    const stat = directory(path);
    if (stat.dev !== original.dev || stat.ino !== original.ino || stat.birthtimeNs !== original.birthtimeNs)
      throw new Error("Worker session directory changed");
  }
  function insert(name: string, value: unknown) {
    check();
    const fd = openSync(join(path, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      constants.O_NOFOLLOW, 0o600);
    try {
      writeFileSync(fd, JSON.stringify(value));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    const folder = openSync(path, constants.O_DIRECTORY | constants.O_RDONLY | constants.O_NOFOLLOW);
    try { fsyncSync(folder); } finally { closeSync(folder); }
  }
  function read<T>(name: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
    check();
    const fd = openSync(join(path, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.geteuid!() || stat.nlink !== 1 ||
          (stat.mode & 0o077) || stat.size > 8192) throw new Error("Invalid worker session record");
      return schema.parse(JSON.parse(readFileSync(fd, "utf8")));
    } finally { closeSync(fd); }
  }

  const key = (owner: WorkerLease) => digest(owner.id) + "." + owner.generation;
  function claim(id: WorkerLease["id"], prior?: WorkerCheckpoint) {
    if (prior && (prior.id !== id || prior.root === turn.id ||
        read(key(prior) + ".seal", checkpoint).token !== prior.token))
      throw new Error("Invalid worker predecessor");
    const owner = lease.parse({ id, generation: (prior?.generation ?? 0) + 1, token: randomUUID(),
      root: turn.id, attempt: runAttemptId });
    insert(key(owner) + ".lease", owner);
    return owner;
  }

  function list() {
    if (!existsSync(path)) return [];
    check();
    const files = new Set(readdirSync(path));
    const latest = new Map<string, number>();
    for (const file of files) {
      const match = /^([a-f0-9]{64})\.(\d+)\.lease$/u.exec(file);
      if (match) latest.set(match[1]!, Math.max(latest.get(match[1]!) ?? 0, Number(match[2])));
    }
    const saved: WorkerCheckpoint[] = [];
    for (const [hash, generation] of latest) {
      const prefix = hash + "." + generation;
      if (!files.has(prefix + ".ready")) continue;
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
    list, claim,
    seal(record: WorkerCheckpoint) {
      const saved = checkpoint.parse(record);
      const owner = read(key(saved) + ".lease", lease);
      if (owner.token !== saved.token || owner.root !== turn.id || owner.attempt !== runAttemptId ||
          saved.root !== turn.id || saved.attempt !== runAttemptId) throw new Error("Stale worker lease");
      insert(key(saved) + ".seal", saved);
      // Publish only after both the seal and its directory entry are
      // durable. A torn write must never resurrect an earlier generation.
      // Make readiness the final exclusive operation. A failed write or
      // sync must not leave a visible marker for an incomplete publication.
      check();
      mkdirSync(join(path, key(saved) + ".ready"), { mode: 0o700 });
    },
  };
}
