import { PostgresHarnessAdmissionBindingPort } from "@repo/persistence";
import { PostgresHarnessReplyClaims } from "@repo/persistence";
import type {
  HarnessAdmissionAccountPort,
  HarnessAdmissionBindingPort,
} from "../../runtime/CloudHarnessAdmissionPorts";
import type { Env } from "../../types/ai";
import { withBrainPersistenceRepository } from "../persistence/BrainPersistenceRepositoryFactory";
import { createHostedHarnessAccounts } from "./HostedHarnessAttemptAuthority";
import { createHostedHarnessObservationRecovery } from "./HostedHarnessObservationRecovery";

/** No account is inferred from a model, a draft or a previous provider session. */
export function composeHostedHarnessAdmission(env: Env, accounts: HarnessAdmissionAccountPort | undefined) {
  return { accounts: accounts ?? createHostedHarnessAccounts(env), bindings: createPostgresHarnessAdmissionBindings(env) };
}

function createPostgresHarnessAdmissionBindings(
  env: Env,
): HarnessAdmissionBindingPort {
  const withBindings = <T>(
    action: (bindings: PostgresHarnessAdmissionBindingPort) => Promise<T>,
  ) =>
    withBrainPersistenceRepository(
      env,
      undefined,
      (client) => new PostgresHarnessAdmissionBindingPort(client),
      action,
    );

  return {
    lookupImmutable: (...args) =>
      withBindings((bindings) => bindings.lookupImmutable(...args)),
    freezeAndClaim: (input) =>
      withBindings((bindings) => bindings.freezeAndClaim(input)),
    attach: (input) => withBindings((bindings) => bindings.attach(input)),
    assertActive: (...args) =>
      withBindings((bindings) => bindings.assertActive(...args)),
    observationsForAttempt(principal, selection, owner) {
      const { environmentId: _, ...scope } = principal;
      const stored = { ...scope, selectionJson: JSON.stringify(selection) };
      const recovery = createHostedHarnessObservationRecovery(env, owner, stored);
      return {
        ...recovery,
        claimReply: origin => withBrainPersistenceRepository(
          env, undefined, client => new PostgresHarnessReplyClaims(client, stored),
          claims => claims.claimReply(origin),
        ),
      };
    },
  };
}
