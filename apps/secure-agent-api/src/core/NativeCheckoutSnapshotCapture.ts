import {
  NativeBootstrapBindingSchema,
  NativeCheckoutBootstrapIntentSchema,
  NativeCheckoutGitIdentitySchema,
  NativeCheckoutGitSnapshotDispatchSchema,
  NativeCheckoutGitSnapshotReceiptSchema,
  type NativeCheckoutBootstrapIntent,
  type NativeCheckoutGitSnapshotDispatch,
  type NativeCheckoutGitSnapshotReceipt,
} from "@repo/worker-protocol/private/native-checkout-bootstrap";
import type { NativeCommandBinding } from "../toolbox/contracts/OwnedSandboxCommand";

/** The caller must hold the original checkout's writer exclusion throughout. */
export async function captureNativeCheckoutSnapshot(
  input: {
    readonly intent: NativeCheckoutBootstrapIntent;
    readonly binding: NativeCommandBinding;
    readonly dispatch: NativeCheckoutGitSnapshotDispatch;
  },
  physical: {
    readIdentity(): Promise<unknown>;
    captureTree(expectedHead: string): Promise<{
      readonly headSha: string;
      readonly treeSha: string;
      readonly originalTransportSettled: true;
    }>;
  },
): Promise<NativeCheckoutGitSnapshotReceipt> {
  const intent = NativeCheckoutBootstrapIntentSchema.parse(input.intent);
  const binding = NativeBootstrapBindingSchema.parse(input.binding);
  const dispatch = NativeCheckoutGitSnapshotDispatchSchema.parse(input.dispatch);
  const expectedBinding = JSON.stringify(binding);
  const readIdentity = async () => {
    const identity = NativeCheckoutGitIdentitySchema.parse(await physical.readIdentity());
    if (JSON.stringify(identity.binding) !== expectedBinding ||
        identity.branch !== intent.workingBranch || identity.tipSha !== intent.authorizedCommitId)
      throw unavailable();
    return JSON.stringify(identity);
  };

  const before = await readIdentity();
  const snapshot = await physical.captureTree(intent.authorizedCommitId);
  if (snapshot.originalTransportSettled !== true || snapshot.headSha !== intent.authorizedCommitId ||
      await readIdentity() !== before)
    throw unavailable();
  if (dispatch.phase === "start" && snapshot.treeSha !== intent.authorizedTreeId)
    throw new Error("NATIVE_CHECKOUT_START_TREE_MISMATCH");

  return NativeCheckoutGitSnapshotReceiptSchema.parse({
    ...dispatch,
    version: 1,
    binding,
    checkoutId: intent.checkoutId,
    headSha: snapshot.headSha,
    treeSha: snapshot.treeSha,
    originalTransportSettled: true,
  });
}

function unavailable(): Error {
  return new Error("NATIVE_CHECKOUT_SNAPSHOT_ORIGINAL_UNAVAILABLE");
}
