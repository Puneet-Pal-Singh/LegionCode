import type { TurnId } from "@repo/platform-protocol";
import type { LifecycleProjection } from "../workflow/conversation-lifecycle-projection.js";
import { sameLifecycleAttempt, type LifecycleAttemptIdentity } from "../workflow/lifecycle-attempt.js";

const MAX_TURNS = 64;
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_TURN_BYTES = MAX_BYTES / 4;
const IDLE_MS = 3 * 60_000;

// Estimate retained data without allocating another copy of a transcript.
// Count shared subtrees more than once and stop early on large tool output.
function estimateBytes(value: unknown, remaining: number, depth = 0): number {
  if (typeof value === "string") return 32 + value.length * 2;
  if (!value || typeof value !== "object") return 16;
  if (depth > 24) return MAX_BYTES;
  let size = 64;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    size += 32 + key.length * 2;
    size += estimateBytes((value as Record<string, unknown>)[key], remaining - size, depth + 1);
    if (size > remaining) break;
  }
  return size;
}

interface Entry {
  readonly owner: number;
  readonly scope: string;
  readonly projection: LifecycleProjection;
  readonly bytes: number;
  touched: number;
}

// One budget across clients in this renderer. An entry must never keep an
// old transport, account object, React component or subscription alive.
const owners = new WeakMap<object, number>();
let nextOwner = 0;
const entries = new Map<TurnId, Entry>();
let retainedBytes = 0;
let timer: ReturnType<typeof setTimeout> | undefined;

function remove(id: TurnId, entry: Entry) {
  retainedBytes -= entry.bytes;
  entries.delete(id);
}

function prune() {
  const now = Date.now();
  for (const [id, entry] of entries) {
    const ttl = entry.touched + IDLE_MS - now;
    if (ttl <= 0 || entries.size > MAX_TURNS || retainedBytes > MAX_BYTES) {
      remove(id, entry);
      continue;
    }
    if (timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined;
        prune();
      }, Math.min(ttl, IDLE_MS));
      // Timers in non-browser SDK consumers must not hold the process open.
      (timer as unknown as { unref?: () => void }).unref?.();
    }
    break;
  }
}

/** Use only for turn IDs selected by a fresh, authorized history read.
 * Never restore an active run, pending approval or recovery from this cache. */
export function settledTurnCache(owner: object, scope: string) {
  const token = owners.get(owner) ?? ++nextOwner;
  owners.set(owner, token);
  return {
    read(id: TurnId, attempt?: LifecycleAttemptIdentity): LifecycleProjection | undefined {
      const entry = entries.get(id);
      if (!entry || entry.owner !== token || entry.scope !== scope) return;
      const captured = entry.projection.runtimeAttempt;
      if (!captured || (attempt && !sameLifecycleAttempt(captured, attempt))) return;
      const now = Date.now();
      if (now - entry.touched >= IDLE_MS) {
        remove(id, entry);
        return;
      }
      entries.delete(id);
      entry.touched = now;
      entries.set(id, entry);
      return entry.projection;
    },
    remember(projection: LifecycleProjection) {
      if (!projection.terminal || !projection.runtimeAttempt || projection.recovery ||
          projection.pendingApproval || projection.lastSequence <= 0) return;
      const id = projection.turnId;
      const previous = entries.get(id);
      if (previous?.projection === projection && previous.owner === token && previous.scope === scope) return;
      if (previous) remove(id, previous);
      const bytes = estimateBytes(projection, MAX_TURN_BYTES) + scope.length * 2 + 128;
      if (bytes > MAX_TURN_BYTES) return;
      entries.set(id, { owner: token, scope, projection, bytes, touched: Date.now() });
      retainedBytes += bytes;
      prune();
    },
  };
}
