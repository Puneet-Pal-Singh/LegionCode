import { isDeepStrictEqual } from "node:util";
import { matchesGrant } from "./local-worker-quota.js";
import { checkpointMember, sameWorkerAuthority } from "./local-worker-continuation.js";
import type { LocalPersistence } from "@repo/event-store/local";
import { idleMessage, type IdleMessage } from "@legioncode/execution-engine/runtime/engine/IdleWorkerMessages";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync,
  opendirSync, readSync, realpathSync, rmdirSync, unlinkSync, writeFileSync,
} from "node:fs";
import { isAbsolute, join, sep } from "node:path";
import { z } from "zod";
import {
  ArtifactIdSchema, WorkerBudgetSnapshotSchema, MAX_DIRECT_WORKERS, DelegationIdSchema, EventIdSchema, LocalSubagentAssignmentSchema, RunAttemptIdSchema, RunIdSchema,
  ThreadIdSchema, TurnIdSchema, type TurnAdmission,
} from "@repo/platform-protocol";
import type { LocalWorkspaceExecutionBinding } from "./local-workspace.js";

// Per thread, context boundary and authority. Reserve room for every
// lifetime generation, including incomplete claims, without evicting fences.
const MAX_SESSIONS = 64;
const MAX_GENERATIONS = 32;
// The staging link is removed before readiness, sharing its reserved slot.
const MAX_ENTRIES = MAX_SESSIONS * MAX_GENERATIONS * (4 + 5 * (1 + MAX_DIRECT_WORKERS));
const MAX_RECORD_BYTES = 8192;
const sender = z.object({
  turn: TurnIdSchema, attempt: RunAttemptIdSchema, run: RunIdSchema, scope: z.string().regex(/^[a-f0-9]{64}$/u),
}).strict();
const mail = z.object({
  token: z.string().uuid(), bindingId: z.string().uuid(), entry: idleMessage,
  // Senderless records can be identified for removal but never delivered.
  sender: sender.optional(),
}).strict();
const recordLimit = (name: string) => name.endsWith(".mail") || name.endsWith(".mail.writing") ? 16384 : MAX_RECORD_BYTES;
// The exclusive local writer may be releasing a terminal attempt while its
// successor reads history. Keep those publications protected until settled.
const publishing = new Set<string>();
const epoch = z.number().int().positive().max(MAX_GENERATIONS);
const lease = z.object({
  id: DelegationIdSchema, generation: epoch, token: z.string().uuid(),
  root: TurnIdSchema, attempt: RunAttemptIdSchema,
}).strict();
const handoff = z.object({
  token: z.string().uuid(), bindingId: z.string().uuid(),
  successor: z.string().uuid(), successorBindingId: z.string().uuid(),
  entries: z.array(idleMessage.pick({ id: true, kind: true }).extend({
    slot: z.number().int().min(0).max(3), fingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
  })).min(1).max(4),
}).strict();
const envelope = lease.extend({
  delivery: z.object({
    kind: z.enum(["consumed", "transport_recovery"]),
    parentTerminal: EventIdSchema, artifactId: ArtifactIdSchema,
  }).strict(),
  bindingId: z.string().uuid(), delegationId: DelegationIdSchema,
  threadId: ThreadIdSchema, turnId: TurnIdSchema, runId: RunIdSchema, runAttemptId: RunAttemptIdSchema,
  name: LocalSubagentAssignmentSchema.shape.title,
  role: LocalSubagentAssignmentSchema.shape.role,
  effort: LocalSubagentAssignmentSchema.shape.reasoning_effort,
});
// Recognize the old seal only to retire a settled identity. It cannot
// establish the original ceiling, generation or prior nested spend.
const legacy = envelope.extend({
  remaining: z.object({
    steps: z.number().int().min(0).max(31), tools: z.number().int().min(0).max(48),
    output_tokens: z.number().int().min(0).max(65536), delegations: z.number().int().min(0).max(2),
  }).strict(),
});
const fields = envelope.extend({
  grant: LocalSubagentAssignmentSchema.shape.budget.unwrap().required(),
  rootGeneration: z.number().int().positive().max(MAX_DIRECT_WORKERS + 1),
  remaining: WorkerBudgetSnapshotSchema,
});
const checkpoint = fields.refine(({ generation, grant, remaining: r }) =>
  matchesGrant(grant, grant) && generation <= r.lifetimeGeneration &&
  r.steps + r.lifetimeGeneration <= grant.max_steps && r.tools <= grant.max_tools &&
  r.output_tokens <= grant.max_output_tokens && r.depth <= grant.max_depth && r.fanout <= grant.max_fanout &&
  r.followups + r.lifetimeGeneration - 1 === grant.max_followups &&
  r.admitted.workspace + r.admitted.evidence + r.delegations === grant.max_delegations);
const stored = z.union([checkpoint, legacy]);
const pending = fields.extend({
  delivery: fields.shape.delivery.omit({ parentTerminal: true }),
});
export type WorkerTerminal = { attempt: TurnAdmission["runAttemptId"]; terminal: z.infer<typeof EventIdSchema>; completed: boolean };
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
// Seals reference canonical child outcomes. Private updates use separate binding-scoped records.
export function workerSessions(binding: LocalWorkspaceExecutionBinding, admission: TurnAdmission,
    authority: unknown, history: readonly TurnAdmission[],
    terminalAttempts: ReadonlyMap<TurnAdmission["turn"]["id"], WorkerTerminal>) {
  const host = binding.workerCheckout;
  if (!host) throw new Error("Worker profile unavailable");
  const { storageDirectory: parent, anchor } = host;
  const { run, turn, runAttemptId } = admission;
  const owned = new Set<string>();
  const staged = new Map<string, WorkerLease>();
  // Discovery uses the last complete inventory. Claims always recheck it
  // synchronously on the same exclusive writer before creating a lease.
  let available: number | undefined;
  const scope = digest([run.userId, run.workspaceId, run.threadId, history[0]!.turn.id, run.workerId,
    run.providerId, run.modelId, run.permissionProfileId, run.mode, binding.workspace.grantedAt,
    binding.workspace.repositoryIdentity, binding.metadataIdentity, authority]);
  const roots = new Map(history.slice(0, -1).map(item => [item.turn.id, item] as const));
  const ancestors = new Map<WorkerLease["root"], number>();
  let ancestor = turn.parentTurnId;
  for (let index = history.length - 2; index >= 0 && ancestor; index--) {
    const prior = history[index]!;
    if (prior.turn.id !== ancestor) continue;
    if (prior.userMessage.branchId !== admission.userMessage.branchId) break;
    ancestors.set(ancestor, index);
    ancestor = prior.turn.parentTurnId;
  }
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
  function writeExclusive(name: string, value: unknown) {
    check();
    const bytes = Buffer.from(JSON.stringify(value));
    if (bytes.length > recordLimit(name)) throw new Error("Worker session record exceeds limit");
    const fd = openSync(join(path, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL |
      constants.O_NOFOLLOW, 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    syncDirectory(path);
  }
  // Only the exclusive writer enters this synchronous section. A scratch
  // name alone never grants a lease, delivery, or continuation. The final
  // name is created without replacement, only after the file is synced.
  function insert(name: string, value: unknown, linked?: () => void) {
    const scratch = name + ".writing";
    writeExclusive(scratch, value);
    check();
    linkSync(join(path, scratch), join(path, name));
    linked?.();
    clearScratch(name, true);
  }

  function clearScratch(name: string, published: boolean) {
    check();
    const scratch = join(path, name + ".writing");
    const stat = lstatSync(scratch, { bigint: true });
    if (!stat.isFile() || stat.uid !== BigInt(process.geteuid!()) || (stat.mode & 0o077n) ||
        stat.size > BigInt(recordLimit(name)) || stat.nlink !== (published ? 2n : 1n))
      throw new Error("Unsafe worker publication");
    if (published) {
      const target = lstatSync(join(path, name), { bigint: true });
      if (stat.dev !== target.dev || stat.ino !== target.ino) throw new Error("Conflicting worker publication");
      syncDirectory(path);
    }
    unlinkSync(scratch);
    syncDirectory(path);
  }

  function readBytes(name: string) {
    check();
    const fd = openSync(join(path, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.uid !== process.geteuid!() || stat.nlink !== 1 ||
          (stat.mode & 0o077) || stat.size > recordLimit(name))
        throw new Error("Invalid worker session record");
      const bytes = Buffer.alloc(stat.size + 1);
      if (readSync(fd, bytes, 0, bytes.length, 0) !== stat.size)
        throw new Error("Worker session record changed");
      return bytes.subarray(0, stat.size);
    } finally { closeSync(fd); }
  }

  function read<T>(name: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>) {
    return schema.parse(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readBytes(name))));
  }

  const revocation = (root: WorkerLease["root"], attempt: WorkerLease["attempt"]) =>
    digest([root, attempt]) + ".revoked";

  function inventory() {
    check();
    const latest = new Map<string, number>();
    const ready = new Set<string>();
    const revoked = new Set<string>();
    const entries = new Map<string, string[]>();
    const folder = opendirSync(path);
    const scratch: string[] = [];
    let count = 0;
    try {
      for (let item = folder.readSync(); item; item = folder.readSync()) {
        if (/^[a-f0-9]{64}\.revoked$/u.test(item.name)) {
          if (++count > MAX_ENTRIES) throw new Error("Worker session directory limit exceeded");
          revoked.add(item.name);
          continue;
        }
        const writing = item.name.endsWith(".writing");
        const name = writing ? item.name.slice(0, -".writing".length) : item.name;
        const match = /^([a-f0-9]{64})\.([1-9]\d?)\.(lease|pending|sealing|seal|ready|[a-f0-9]{64}\.(?:[0-3]\.mail|done))$/u.exec(name);
        if (!match || Number(match[2]) > MAX_GENERATIONS) throw new Error("Unexpected worker session entry");
        if (writing) {
          if (scratch.length >= MAX_SESSIONS || match[3] === "ready" || match[3] === "seal" || match[3] === "sealing")
            throw new Error("Unexpected worker scratch entry");
          scratch.push(name);
          continue;
        }
        if (++count > MAX_ENTRIES) throw new Error("Worker session directory limit exceeded");
        const hash = match[1]!;
        const names = entries.get(hash) ?? [];
        names.push(item.name);
        entries.set(hash, names);
        if (match[3] === "ready") ready.add(item.name);
        if (match[3] === "lease") latest.set(hash, Math.max(latest.get(hash) ?? 0, Number(match[2])));
        if (latest.size > MAX_SESSIONS) throw new Error("Worker session count exceeded");
      }
    } finally { folder.closeSync(); }
    // Never modify the directory during enumeration or recover authority
    // from an incomplete scan. A linked final record survives this cleanup.
    for (const name of scratch) clearScratch(name, entries.get(name.slice(0, 64))?.includes(name) ?? false);
    return { latest, ready, count, entries,
      revoked: (root: WorkerLease["root"], attempt: WorkerLease["attempt"]) => revoked.has(revocation(root, attempt)),
    };
  }

  const key = (owner: WorkerLease) => digest(owner.id) + "." + owner.generation;

  // Each new root starts a fresh SQLite sequence. Its generations must
  // extend the same lifetime without replenishing any account.
  function checkLineage(record: z.infer<typeof pending>) {
    let current = record;
    while (current.generation > 1) {
      const prefix = digest(current.id) + "." + (current.generation - 1);
      const prior = read(prefix + ".seal", checkpoint);
      const held = read(prefix + ".lease", lease);
      const before = prior.remaining;
      const after = current.remaining;
      if (key(prior) !== prefix || key(held) !== prefix || prior.token !== held.token ||
          prior.root !== held.root || prior.attempt !== held.attempt || prior.root === current.root ||
          prior.name !== current.name || prior.role !== current.role || prior.effort !== current.effort ||
          !isDeepStrictEqual(prior.grant, current.grant) ||
          before.lifetimeGeneration + current.rootGeneration !== after.lifetimeGeneration ||
          before.steps < after.steps + current.rootGeneration || before.tools < after.tools ||
          before.output_tokens < after.output_tokens || before.depth < after.depth || before.fanout < after.fanout ||
          before.admitted.workspace > after.admitted.workspace || before.admitted.evidence > after.admitted.evidence)
        throw new Error("Worker quota lineage changed");
      current = prior;
    }
    if (current.rootGeneration !== current.remaining.lifetimeGeneration)
      throw new Error("Invalid initial worker generation");
  }

  const mailPrefix = (owner: WorkerLease, bindingId: string) =>
    key(owner) + "." + digest([owner.token, bindingId]) + ".";

  const currentSender = { turn: turn.id, attempt: runAttemptId, run: run.id, scope };
  // Only this live writer may authorize its own still-unsettled entries.
  const sent = new Map<string, { owner: WorkerLease; bindingId: string; fingerprint: string }>();
  let stopped = false;

  function senderPosition(name: string, saved: z.infer<typeof mail>, first: number, files: ReturnType<typeof inventory>) {
    const from = saved.sender;
    if (!from || from.scope !== scope || files.revoked(from.turn, from.attempt)) return;
    if (from.turn === turn.id) {
      if (!stopped && from.attempt === runAttemptId && from.run === run.id &&
          sent.get(name)?.fingerprint === digest(saved)) return history.length - 1;
      return;
    }
    const position = ancestors.get(from.turn);
    const prior = roots.get(from.turn);
    const terminal = terminalAttempts.get(from.turn);
    if (position !== undefined && position >= first && prior && sameWorkerAuthority(prior, admission) &&
        prior.run.id === from.run && prior.runAttemptId === from.attempt &&
        terminal?.attempt === from.attempt && terminal.completed) return position;
  }

  // Older writers could stop anywhere in the canonical mail serialization.
  // Recognize only a prefix under the verified recipient. Never complete a
  // fragment, infer a sender, or make its slot available for overwrite.
  function incompleteMail(bytes: Buffer, owner: WorkerLease, bindingId: string) {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes, { stream: true });
    const splitCharacter = Buffer.byteLength(text) !== bytes.length;
    const header = JSON.stringify({ token: owner.token, bindingId }).slice(0, -1) + ',"entry":{"id":"toolcall_';
    if (header.startsWith(text)) return !splitCharacter;
    if (!text.startsWith(header)) return false;
    const id = text.slice(header.length, header.length + 64);
    if (!/^[a-f0-9]+$/u.test(id)) return false;
    if (id.length < 64) return !splitCharacter;
    const rest = text.slice(header.length + 64);
    const labels = ['","kind":"message","message":"', '","kind":"question","message":"'];
    const label = labels.find(item => rest.startsWith(item));
    if (!label) return !splitCharacter && labels.some(item => item.startsWith(rest));

    // A cut inside a JSON string can also split an escape or UTF-8 character.
    let length = 0;
    for (let i = label.length; i < rest.length; i++) {
      const char = rest[i]!;
      if (char === '"') {
        if (splitCharacter || !length) return false;
        const literal = rest.slice(label.length - 1, i + 1);
        const message = idleMessage.shape.message.safeParse(JSON.parse(literal));
        if (!message.success || JSON.stringify(message.data) !== literal) return false;
        const suffix = rest.slice(i + 1);
        if (!suffix || suffix === "}") return true;
        // Only an actual admission in this context can explain a partial
        // sender suffix. The complete record still requires normal validation.
        return history.some(item => {
          const from = { turn: item.turn.id, attempt: item.runAttemptId, run: item.run.id, scope };
          const ending = '},"sender":' + JSON.stringify(from) + '}';
          return suffix.length < ending.length && ending.startsWith(suffix);
        });
      }
      if (++length > 2048 || char < " ") return false;
      if (char !== "\\") continue;
      const escape = rest[++i];
      if (!escape) return !splitCharacter;
      if (escape === "u") {
        const hex = rest.slice(i + 1, i + 5);
        if (!/^[a-f0-9]*$/u.test(hex)) return false;
        if (hex.length < 4) return !splitCharacter;
        i += 4;
      } else if (!'"\\bfnrt'.includes(escape)) return false;
    }
    return !splitCharacter || length < 2048;
  }

  const fragments = new Map<string, string>();
  function readIdle(name: string, owner: WorkerLease, bindingId: string) {
    const bytes = readBytes(name);
    const fragment = fragments.get(name);
    if (fragment) {
      if (digest(bytes) !== fragment) throw new Error("Worker inbox fragment changed");
      return;
    }
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      if (owned.has(owner.token) || !incompleteMail(bytes, owner, bindingId))
        throw new Error("Invalid worker inbox record");
      fragments.set(name, digest(bytes));
      return;
    }
    return mail.parse(value);
  }

  // Each binding keeps four stable slots. Reusing a hole after cancellation
  // must not move a later sender ahead of surviving earlier mail.
  function idle(owner: WorkerLease, bindingId: string, append?: IdleMessage) {
    if (stopped) throw new Error("Worker sender stopped");
    const files = inventory();
    const prefix = key(owner);
    const hash = digest(owner.id);
    const held = read(prefix + ".lease", lease);
    if (files.latest.get(hash) !== owner.generation || key(held) !== prefix || held.token !== owner.token ||
        held.root !== owner.root || held.attempt !== owner.attempt) throw new Error("Expired worker inbox");
    const first = owned.has(owner.token) ? history.length - 1 : ancestors.get(owner.root);
    if (first === undefined || files.revoked(owner.root, owner.attempt) || files.revoked(turn.id, runAttemptId))
      throw new Error("Superseded worker inbox");
    if (!owned.has(owner.token)) {
      const terminal = terminalAttempts.get(owner.root);
      if (!files.ready.has(prefix + ".ready") || terminal?.attempt !== owner.attempt)
        throw new Error("Unsettled worker inbox");
      const saved = read(prefix + ".seal", checkpoint);
      if (saved.token !== owner.token || saved.bindingId !== bindingId || saved.id !== owner.id ||
          saved.generation !== owner.generation || saved.root !== owner.root || saved.attempt !== owner.attempt ||
          saved.delivery.parentTerminal !== terminal.terminal)
        throw new Error("Worker inbox binding changed");
    } else if (held.root !== turn.id || held.attempt !== runAttemptId) throw new Error("Stale inbox owner");

    const base = mailPrefix(owner, bindingId);
    const names = files.entries.get(hash)!.filter(name => name.startsWith(base));
    if (names.includes(base + "done")) throw new Error("Worker inbox already transferred");
    const expired: string[] = [];
    const batch = names.flatMap(name => {
      const saved = readIdle(name, owner, bindingId);
      if (!saved) return [];
      if (saved.token !== owner.token || saved.bindingId !== bindingId) throw new Error("Invalid worker inbox binding");
      const position = senderPosition(name, saved, first, files);
      if (position === undefined) {
        expired.push(name);
        return [];
      }
      return [{ position, slot: Number(name[base.length]), entry: saved.entry, fingerprint: digest(saved) }];
    }).sort((a, b) => a.position - b.position || a.slot - b.slot);
    if (new Set(batch.map(item => item.entry.id)).size !== batch.length)
      throw new Error("Ambiguous worker mail identity");
    if (expired.length) {
      check();
      for (const name of expired) unlinkSync(join(path, name));
      syncDirectory(path);
    }
    if (append) {
      const prior = batch.find(item => item.entry.id === append.id);
      if (prior && (prior.position !== history.length - 1 || digest(prior.entry) !== digest(append)))
        throw new Error("Conflicting idle message");
      const slot = [0, 1, 2, 3].find(index => !fragments.has(base + index + ".mail") &&
        !batch.some(item => item.slot === index));
      if (!prior && slot !== undefined) {
        const name = base + slot + ".mail";
        const record = mail.parse({ token: owner.token, bindingId, entry: append, sender: currentSender });
        const fingerprint = digest(record);
        insert(name, record, () => sent.set(name, { owner, bindingId, fingerprint }));
        batch.push({ position: history.length - 1, slot, entry: append, fingerprint });
      }
      if (inventory().latest.get(hash) !== owner.generation) throw new Error("Worker inbox claim changed");
    }
    return {
      entries: batch.map(item => item.entry),
      proof: batch.map(({ slot, entry: { id, kind }, fingerprint }) => ({ slot, id, kind, fingerprint })),
    };
  }

  function clearSent() {
    if (!sent.size) return;
    const files = inventory();
    for (const [name, { owner, bindingId, fingerprint }] of sent) {
      const hash = digest(owner.id);
      const names = files.entries.get(hash);
      if (!names?.includes(name) || names.includes(mailPrefix(owner, bindingId) + "done") ||
          files.latest.get(hash) !== owner.generation || read(key(owner) + ".lease", lease).token !== owner.token)
        continue;
      const saved = read(name, mail);
      if (saved.sender?.turn !== turn.id || saved.sender.attempt !== runAttemptId ||
          saved.token !== owner.token || saved.bindingId !== bindingId || digest(saved) !== fingerprint)
        throw new Error("Stale worker mail");
      unlinkSync(join(path, name));
    }
    syncDirectory(path);
    sent.clear();
  }

  function clearStaged() {
    if (!staged.size) return;
    const files = inventory();
    for (const [name, owner] of staged) {
      const hash = digest(owner.id);
      if (!files.entries.get(hash)?.includes(name)) continue;
      if (!owned.has(owner.token) || files.latest.get(hash) !== owner.generation ||
          read(key(owner) + ".lease", lease).token !== owner.token)
        throw new Error("Stale worker preparation");
      unlinkSync(join(path, name));
    }
    syncDirectory(path);
    staged.clear();
  }

  // Stop and permission changes invalidate the attempt before touching any
  // individual record. A crash or failed cleanup leaves the denial in place.
  let revocationUnconfirmed = false;
  function stopMail() {
    stopped = true;
    if (!sent.size && !staged.size) return;
    revocationUnconfirmed = true;
    check();
    const marker = join(path, revocation(turn.id, runAttemptId));
    mkdirSync(marker, { mode: 0o700, recursive: true });
    directory(marker);
    syncDirectory(path);
    revocationUnconfirmed = false;
    try {
      clearStaged();
      clearSent();
      check();
      rmdirSync(marker);
      syncDirectory(path);
    } catch {
      console.error("Local worker revocation cleanup incomplete.");
    }
  }

  // SQLite owns delivery. A durable, body-free receipt fences the source
  // before any unlink, even if cleanup stops midway through the batch.
  function clearDelivered(base: string, receipt: z.infer<typeof handoff>, names: readonly string[]) {
    const remove: string[] = [];
    for (const entry of receipt.entries) {
      const name = base + entry.slot + ".mail";
      if (!names.includes(name)) continue;
      const saved = read(name, mail);
      if (saved.token !== receipt.token || saved.bindingId !== receipt.bindingId ||
          saved.entry.id !== entry.id || saved.entry.kind !== entry.kind || digest(saved) !== entry.fingerprint)
        throw new Error("Worker inbox receipt mismatch");
      remove.push(name);
    }
    check();
    for (const name of remove) unlinkSync(join(path, name));
    syncDirectory(path);
  }

  // A filesystem failure after SQLite admission must not cancel the child.
  // Retry only the text-free proof before publishing a resumable checkpoint.
  const cleanup = new Map<string, { source: WorkerLease; receipt: z.infer<typeof handoff> }>();
  function confirmIdle(source: WorkerLease, bindingId: string, successor: WorkerLease,
      successorBindingId: string, entries: z.infer<typeof handoff>["entries"]) {
    const receipt = handoff.parse({
      token: source.token, bindingId, successor: successor.token, successorBindingId,
      entries,
    });
    for (const entry of entries) sent.delete(mailPrefix(source, bindingId) + entry.slot + ".mail");
    cleanup.set(successorBindingId, { source, receipt });
    finishCleanup(source, successor, receipt);
  }

  function finishCleanup(source: WorkerLease, successor: WorkerLease, receipt: z.infer<typeof handoff>) {
    const { bindingId, successorBindingId } = receipt;
    const files = inventory();
    const hash = digest(source.id);
    const held = read(key(successor) + ".lease", lease);
    const prior = read(key(source) + ".lease", lease);
    if (source.id !== successor.id || bindingId === successorBindingId ||
        receipt.token !== source.token || receipt.successor !== successor.token ||
        !owned.has(successor.token) || files.latest.get(hash) !== successor.generation ||
        held.id !== successor.id || held.generation !== successor.generation || held.token !== successor.token ||
        held.root !== turn.id || held.attempt !== runAttemptId ||
        prior.id !== source.id || prior.generation !== source.generation || prior.token !== source.token ||
        prior.root !== source.root || prior.attempt !== source.attempt)
      throw new Error("Stale worker inbox handoff");
    if (source.token === successor.token) {
      if (source.generation !== successor.generation) throw new Error("Invalid in-turn predecessor");
    } else {
      const seal = read(key(source) + ".seal", checkpoint);
      if (source.generation + 1 !== successor.generation || files.ready.has(key(source) + ".ready") ||
          seal.token !== source.token || seal.bindingId !== bindingId || seal.id !== source.id ||
          seal.root !== source.root || seal.attempt !== source.attempt || seal.generation !== source.generation ||
          terminalAttempts.get(source.root)?.attempt !== source.attempt)
        throw new Error("Invalid worker inbox predecessor");
    }
    const base = mailPrefix(source, bindingId);
    const names = files.entries.get(hash)!;
    const marker = base + "done";
    if (names.includes(marker)) {
      if (digest(read(marker, handoff)) !== digest(receipt)) throw new Error("Conflicting worker handoff");
      syncDirectory(path);
    } else {
      const pending = names.filter(name => {
        if (!name.startsWith(base)) return false;
        const fragment = fragments.get(name);
        if (!fragment) return true;
        if (digest(readBytes(name)) !== fragment) throw new Error("Worker inbox fragment changed");
        return false;
      });
      if (pending.length !== receipt.entries.length || receipt.entries.some(entry => {
        const name = base + entry.slot + ".mail";
        return !pending.includes(name) || digest(read(name, mail)) !== entry.fingerprint;
      }))
        throw new Error("Worker inbox changed during transfer");
      insert(marker, receipt);
    }
    clearDelivered(base, receipt, names);
    cleanup.delete(successorBindingId);
  }

  // Retire a whole identity, never an individual generation. First remove
  // every continuation capability durably, then unlink the data, retaining
  // the newest fence until its predecessors are durably gone.
  function retire(owner: WorkerLease, files: ReturnType<typeof inventory>) {
    check();
    const hash = digest(owner.id);
    const fence = key(owner) + ".lease";
    if (files.latest.get(hash) !== owner.generation || read(fence, lease).token !== owner.token)
      throw new Error("Stale worker retirement");
    const names = files.entries.get(hash)!;
    // Revoke recovery before removing readiness. A crash during retirement
    // must never let discovery rebuild a removed capability.
    for (const name of names) {
      if (name.endsWith(".pending")) {
        read(name, pending);
        unlinkSync(join(path, name));
      }
    }
    syncDirectory(path);
    for (const name of names) {
      if (name.endsWith(".pending")) continue;
      const entry = join(path, name);
      if (name.endsWith(".ready")) {
        directory(entry);
        rmdirSync(entry);
      } else {
        const stat = lstatSync(entry);
        if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid!() || (stat.mode & 0o077))
          throw new Error("Unsafe worker session entry");
      }
    }
    syncDirectory(path);
    check();
    for (const name of names) {
      if (name !== fence && !name.endsWith(".ready") && !name.endsWith(".pending")) unlinkSync(join(path, name));
    }
    syncDirectory(path);
    check();
    unlinkSync(join(path, fence));
    syncDirectory(path);
  }

  function claim(id: WorkerLease["id"], prior?: WorkerCheckpoint) {
    const { latest, ready, count, revoked } = inventory();
    if (stopped || revoked(turn.id, runAttemptId) || (prior && revoked(prior.root, prior.attempt)))
      throw new Error("Revoked worker claim");
    if (!prior && latest.has(digest(id))) throw new Error("Worker identity already claimed");
    if (count + 4 > MAX_ENTRIES || (!prior && latest.size >= MAX_SESSIONS))
      throw new Error("Worker session storage full");
    if (prior && (prior.id !== id || prior.root === turn.id || latest.get(digest(id)) !== prior.generation ||
        !ready.has(key(prior) + ".ready") ||
        !isDeepStrictEqual(read(key(prior) + ".seal", checkpoint), prior)))
      throw new Error("Invalid worker predecessor");
    if (prior) checkLineage(prior);
    const owner = lease.parse({ id, generation: (prior?.generation ?? 0) + 1, token: randomUUID(),
      root: turn.id, attempt: runAttemptId });
    available = undefined;
    insert(key(owner) + ".lease", owner);
    if (prior) {
      // Consume the predecessor exactly once. A delayed claimant cannot
      // reuse a removed generation even if it read the old seal earlier.
      rmdirSync(join(path, key(prior) + ".ready"));
      syncDirectory(path);
    }
    available = MAX_SESSIONS - latest.size - (prior ? 0 : 1);
    owned.add(owner.token);
    publishing.add(owner.token);
    return owner;
  }

  // Resume an interrupted staging write or an older unpublished direct write.
  // Only append the missing suffix of the exact canonical serialization. Never
  // truncate, replace, or repair a conflicting file or an unexpected hard link.
  function verifyUnpublished(name: string, saved: WorkerCheckpoint, stagingLink?: string) {
    check();
    const expected = Buffer.from(JSON.stringify(saved));
    if (expected.length > recordLimit(name)) throw new Error("Worker session record exceeds limit");
    const access = stagingLink ? constants.O_RDONLY : constants.O_RDWR | constants.O_APPEND;
    const fd = openSync(join(path, name), access | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd, { bigint: true });
      if (!stat.isFile() || stat.uid !== BigInt(process.geteuid!()) || (stat.mode & 0o077n) ||
          stat.nlink !== (stagingLink ? 2n : 1n) || stat.size > BigInt(expected.length))
        throw new Error("Unsafe unpublished worker seal");
      const size = Number(stat.size);
      if (stagingLink) {
        const source = lstatSync(join(path, stagingLink), { bigint: true });
        if (source.dev !== stat.dev || source.ino !== stat.ino || size !== expected.length)
          throw new Error("Uncertain worker seal publication");
      }
      const bytes = Buffer.alloc(size + 1);
      if (readSync(fd, bytes, 0, bytes.length, 0) !== size ||
          !expected.subarray(0, size).equals(bytes.subarray(0, size)))
        throw new Error("Conflicting worker seal");
      if (size < expected.length) writeFileSync(fd, expected.subarray(size));
      fsyncSync(fd);
    } finally { closeSync(fd); }
  }

  function promote(saved: WorkerCheckpoint, files: ReturnType<typeof inventory>) {
    const prefix = key(saved);
    const seal = prefix + ".seal";
    const staging = prefix + ".sealing";
    const names = files.entries.get(digest(saved.id))!;
    if (names.includes(seal) && !names.includes(staging)) {
      verifyUnpublished(seal, saved);
    } else {
      if (!names.includes(seal)) {
        if (names.includes(staging)) verifyUnpublished(staging, saved);
        else writeExclusive(staging, saved);
        check();
        // link is atomic and fails if another publisher already owns the name.
        linkSync(join(path, staging), join(path, seal));
      }
      // A crash after link can leave both names. Only remove the staging
      // link when the two private names account for every link to this inode.
      verifyUnpublished(seal, saved, staging);
      syncDirectory(path);
      unlinkSync(join(path, staging));
    }
    syncDirectory(path);
    if (!isDeepStrictEqual(read(seal, checkpoint), saved)) throw new Error("Conflicting worker seal");
    check();
    const marker = join(path, prefix + ".ready");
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
  }

  // Direct writes from earlier versions could leave a partial JSON object.
  // Only abandon an unpublished preparation matching the settled lease prefix.
  // Leave the lease in place for normal fenced retirement during list().
  function readPreparation(owner: WorkerLease) {
    const prefix = key(owner);
    const name = prefix + ".pending";
    const bytes = readBytes(name);
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch (error) {
      const start = Buffer.from(JSON.stringify(owner).slice(0, -1) + ",");
      const length = Math.min(start.length, bytes.length);
      if (!bytes.subarray(0, length).equals(start.subarray(0, length))) throw error;
      const current = inventory();
      const hash = digest(owner.id);
      const names = current.entries.get(hash);
      if (current.latest.get(hash) !== owner.generation || publishing.has(owner.token) ||
          current.ready.has(prefix + ".ready") || names?.includes(prefix + ".seal") || names?.includes(prefix + ".sealing") ||
          !isDeepStrictEqual(read(prefix + ".lease", lease), owner) || !readBytes(name).equals(bytes)) throw error;
      unlinkSync(join(path, name));
      syncDirectory(path);
      return;
    }
    return pending.parse(value);
  }

  async function reconcile(results: LocalPersistence["childResults"]) {
    if (!existsSync(path)) return;
    const files = inventory();
    let unavailable = false;
    for (const [hash, generation] of files.latest) {
      const prefix = hash + "." + generation;
      const name = prefix + ".pending";
      if (files.ready.has(prefix + ".ready") || !files.entries.get(hash)!.includes(name)) continue;
      try {
        const owner = read(prefix + ".lease", lease);
        if (key(owner) !== prefix || publishing.has(owner.token)) continue;
        const terminal = terminalAttempts.get(owner.root);
        const parent = roots.get(owner.root);
        if (!terminal || terminal.attempt !== owner.attempt || !parent || !sameWorkerAuthority(parent, admission)) continue;
        if (files.revoked(owner.root, owner.attempt)) continue;
        const draft = readPreparation(owner);
        if (!draft) continue;
        if (key(draft) !== prefix || draft.token !== owner.token || draft.root !== owner.root ||
            draft.attempt !== owner.attempt) throw new Error("Worker preparation mismatch");
        const saved = checkpoint.parse({ ...draft, delivery: { ...draft.delivery, parentTerminal: terminal.terminal } });
        const member = await checkpointMember(saved, parent, results);
        // Graph access yielded. Recheck the complete inventory and exact
        // claim before either granting readiness or retiring the identity.
        const current = inventory();
        if (current.latest.get(hash) !== generation || current.ready.has(prefix + ".ready") ||
            publishing.has(owner.token) || digest(read(prefix + ".lease", lease)) !== digest(owner) ||
            digest(read(name, pending)) !== digest(draft)) continue;
        if (current.revoked(owner.root, owner.attempt)) continue;
        if (member) {
          if (member.binding.worker?.generation !== saved.rootGeneration)
            throw new Error("Worker checkpoint generation changed");
          checkLineage(saved);
          promote(saved, current);
        }
        else retire(owner, current);
      } catch {
        unavailable = true;
      }
    }
    if (unavailable) console.error("Some local worker checkpoints could not be reconciled.");
  }

  function list() {
    if (!existsSync(path)) {
      available = MAX_SESSIONS;
      return [];
    }
    // Never authorize from a partial directory scan. A later unseen
    // lease could have consumed an otherwise valid checkpoint.
    const files = inventory();
    const { latest, ready } = files;
    // A crash or failed rollback may leave a visible but unconfirmed marker.
    // Re-establish durability before exposing any observed checkpoint.
    syncDirectory(path);
    const saved: WorkerCheckpoint[] = [];
    let unavailable = false;
    for (const [hash, generation] of latest) {
      const prefix = hash + "." + generation;
      try {
        const owner = read(prefix + ".lease", lease);
        if (key(owner) !== prefix) throw new Error("Worker lease mismatch");
        if (publishing.has(owner.token)) continue;
        const settled = terminalAttempts.get(owner.root)?.attempt === owner.attempt;
        if (files.revoked(owner.root, owner.attempt)) {
          if (settled) retire(owner, files);
          continue;
        }
        if (!ready.has(prefix + ".ready")) {
          if (settled && !files.entries.get(hash)!.includes(prefix + ".pending")) retire(owner, files);
          continue;
        }
        if (!settled) continue;
        directory(join(path, prefix + ".ready"));
        const record = read(prefix + ".seal", stored);
        if (key(owner) !== prefix || key(record) !== prefix || record.token !== owner.token ||
            record.root !== owner.root || record.attempt !== owner.attempt) throw new Error("Worker lease mismatch");
        if (record.delivery.parentTerminal !== terminalAttempts.get(owner.root)?.terminal) continue;
        if ("grant" in record && generation < MAX_GENERATIONS) {
          checkLineage(record);
          saved.push(record);
        } else retire(owner, files);
      } catch {
        // A torn or unreadable latest generation still occupies a slot.
        // Never fall back to an older generation of this identity.
        unavailable = true;
      }
    }
    if (unavailable) console.error("Some local worker sessions could not be recovered.");
    available = MAX_SESSIONS - inventory().latest.size;
    return saved;
  }

  function discard(owner: WorkerLease) {
    if (!owned.has(owner.token)) return;
    available = undefined;
    try {
      const files = inventory();
      retire(owner, files);
      available = MAX_SESSIONS - files.latest.size + 1;
    } finally {
      publishing.delete(owner.token);
      owned.delete(owner.token);
    }
  }
  return {
    async reconcile(results: LocalPersistence["childResults"]) {
      try { await reconcile(results); }
      catch { console.error("Local worker checkpoint inventory unavailable."); }
    },
    list() {
      try { return list(); }
      catch {
        available = undefined;
        console.error("Local worker session inventory unavailable. Continuations disabled.");
        return [];
      }
    },
    get capacity() { return available ?? 0; },
    get unavailable() { return available === undefined; },
    claim, discard, idle, confirmIdle, stopMail,
    close(prior: WorkerCheckpoint) {
      discard(claim(prior.id, prior));
    },
    revokePending: stopMail,
    release() {
      if (revocationUnconfirmed) stopMail();
      for (const token of owned) publishing.delete(token);
      stopped = true;
      sent.clear();
      owned.clear();
      staged.clear();
      cleanup.clear();
    },
    stage(record: z.infer<typeof pending>) {
      if (stopped) throw new Error("Worker preparation revoked");
      const saved = pending.parse(record);
      checkLineage(saved);
      const owner = read(key(saved) + ".lease", lease);
      const files = inventory();
      if (files.revoked(turn.id, runAttemptId) || key(owner) !== key(saved) || files.latest.get(digest(saved.id)) !== saved.generation ||
          !owned.has(owner.token) || owner.token !== saved.token || owner.root !== turn.id || owner.attempt !== runAttemptId ||
          saved.root !== turn.id || saved.attempt !== runAttemptId) throw new Error("Stale worker lease");
      for (const { source, receipt } of cleanup.values()) {
        if (receipt.successor === owner.token) finishCleanup(source, owner, receipt);
      }
      const name = key(saved) + ".pending";
      insert(name, saved, () => staged.set(name, owner));
    },
  };
}
