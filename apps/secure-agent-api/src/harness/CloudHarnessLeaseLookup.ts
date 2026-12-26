import { HarnessServiceConnectSchema } from "@repo/worker-protocol";
import {
  validExecutionDomain,
  type DomainSession,
} from "../core/ExecutionSessionDomain";
import {
  createSandboxId,
  type SandboxExecutionLease,
} from "../ports/SandboxExecutionLease";

export type HarnessConnection = ReturnType<
  typeof HarnessServiceConnectSchema.parse
>;

/** Only a live delegated checkout may reach the private host. Never return
 * session secrets, Native bindings or provider state across the RPC boundary. */
export async function authorizeCloudHarnessLease(
  records: ReadonlyArray<
    readonly [string, DomainSession & { token: string; expiresAt: number }]
  >,
  input: HarnessConnection,
  bearer: string,
  sessionKey: (owner: string) => string,
): Promise<SandboxExecutionLease | null> {
  const { lease: expected, scope } = HarnessServiceConnectSchema.parse(input);
  const matches = records.filter(
    ([, value]) =>
      value.lease.leaseId === expected.leaseId &&
      value.lease.sandboxId === expected.sandboxId &&
      value.lease.generation === expected.generation,
  );
  if (matches.length !== 1) return null;
  const [key, row] = matches[0]!;
  const { lease } = row;
  if (
    row.cleanupInProgress ||
    row.nativeSandboxBinding ||
    key !== sessionKey(lease.owner) ||
    !row.token ||
    !bearer
  )
    return null;

  const a = new TextEncoder().encode(bearer);
  const b = new TextEncoder().encode(row.token);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++)
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  if (diff) return null;

  const binding = await validExecutionDomain(row);
  if (
    binding?.domain !== "delegated_harness" ||
    binding.scope.userId !== scope.userId ||
    binding.scope.brainSessionId !== scope.sessionId ||
    binding.scope.workspaceId !== scope.workspaceId ||
    binding.scope.threadId !== scope.threadId ||
    binding.scope.turnId !== scope.turnId ||
    binding.scope.runId !== scope.runId ||
    binding.scope.runAttemptId !== scope.runAttemptId ||
    lease.sandboxId !==
      (await createSandboxId(
        scope.workspaceId,
        scope.runAttemptId,
        lease.generation,
      ))
  )
    return null;
  const now = Date.now();
  return Number.isFinite(row.expiresAt) &&
    row.expiresAt > now &&
    Number.isFinite(lease.expiresAt) &&
    lease.expiresAt > now
    ? lease
    : null;
}
