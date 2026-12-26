import {
  PostgresHarnessObservationRepository,
  type HostedObservationOwner,
} from "@repo/persistence";
import { createHarnessObservationRecovery } from "@repo/runtime-kernel";
import type { Env } from "../../types/ai";
import { withBrainPersistenceRepository } from "../persistence/BrainPersistenceRepositoryFactory";

export function createHostedHarnessObservationRecovery(
  env: Env,
  owner: HostedObservationOwner,
  selection: Parameters<typeof createHarnessObservationRecovery>[0],
) {
  const original = structuredClone(owner);
  // Each operation leases its own client. No transaction escapes this scope.
  return createHarnessObservationRecovery(selection, operation =>
    withBrainPersistenceRepository(
      env,
      undefined,
      client => new PostgresHarnessObservationRepository(client, original),
      operation,
    ),
  );
}
