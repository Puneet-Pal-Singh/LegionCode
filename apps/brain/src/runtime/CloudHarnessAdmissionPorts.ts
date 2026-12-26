import type {
  HarnessAdmissionSelection,
  HarnessCapabilities,
  HarnessSelection,
  RunAttemptId,
  ThreadId,
  TurnId,
} from "@repo/platform-protocol";
import type { HarnessObservationCommitPort } from "@repo/runtime-kernel";
import type { ProviderId } from "@repo/shared-types";
import type { HarnessSession } from "@repo/worker-protocol/private/harness";

export interface HarnessAdmissionPrincipal {
  readonly userId: string;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly threadId: ThreadId;
  readonly turnId: TurnId;
  readonly runAttemptId: RunAttemptId;
  readonly runId: string;
  readonly environmentId: string;
}
export type HarnessAccountFacts = Pick<
  HarnessSelection,
  | "harness"
  | "instanceId"
  | "connectionId"
  | "authOwnerGeneration"
  | "modelId"
  | "billingSource"
  | "runtimeVersion"
  | "protocolVersion"
  | "transport"
> & {
  readonly providerId: ProviderId;
  readonly capabilities: HarnessCapabilities;
};
/** The connection service verifies account access, instance ownership and the
 * selected revision before the workspace is checked out. */
export interface HarnessAdmissionAccountPort {
  resolveForAdmission(
    principal: HarnessAdmissionPrincipal,
    expected: HarnessAdmissionSelection,
  ): Promise<HarnessAccountFacts>;
  assertForAttempt(
    principal: HarnessAdmissionPrincipal,
    selection: HarnessSelection,
  ): Promise<void>;
  /** Resolve the connection for this attempt. Only the execution host parses
   * the credential material against the shared credential schema. */
  resolveForAttempt(
    binding: HarnessAdmissionPrincipal & {
      readonly connectionId: string;
      readonly providerId: ProviderId;
      readonly ownerGeneration: number;
    },
  ): Promise<unknown>;
}
/** The binding repository uses the same transaction as the event writer.
 * freezeAndClaim MUST lock/compare the authoritative next-selection revision and
 * account/instance pins, verify the admitted fingerprint and freeze the resolved
 * selection with the execution claim in that SAME transaction. Preflight is not
 * authority. An exact retry reads its immutable binding, never current defaults. */
export interface HarnessAdmissionBindingPort {
  /** Look up the immutable same-attempt binding first. Changed expected capture
   * must conflict; an existing binding is never re-resolved from new preferences. */
  lookupImmutable(
    principal: HarnessAdmissionPrincipal,
    expected: HarnessAdmissionSelection,
    admissionFingerprint: string,
  ): Promise<HarnessSelection | null>;
  freezeAndClaim(input: {
    readonly principal: HarnessAdmissionPrincipal;
    readonly selection: HarnessSelection;
    readonly claimId: string;
    readonly expectedSelection: HarnessAdmissionSelection;
    readonly admissionFingerprint: string;
  }): Promise<"claimed" | "already_claimed" | "recovery_required" | "settled">;
  observationsForAttempt(
    principal: HarnessAdmissionPrincipal,
    selection: HarnessSelection,
    owner: import("@repo/persistence").HostedObservationOwner,
  ): HarnessObservationCommitPort;
  attach(input: {
    readonly principal: HarnessAdmissionPrincipal;
    readonly selection: HarnessSelection;
    readonly session: HarnessSession;
  }): Promise<void>;
  assertActive(
    principal: HarnessAdmissionPrincipal,
    selection: HarnessSelection,
  ): Promise<void>;
}
