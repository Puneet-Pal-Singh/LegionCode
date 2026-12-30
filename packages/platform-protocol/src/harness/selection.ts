import { z } from "zod";
import { ModelIdSchema } from "../ids.js";
import { HarnessKindSchema } from "./kind.js";

const Reference = z.string().trim().min(1).max(256);
/** Pre-admission intent: no attempt IDs, external IDs, policy pins or secrets.
 * This is the shared definition re-exported by harness operations. */
export const HarnessNextSelectionSchema = z
  .object({
    harness: HarnessKindSchema,
    instanceId: Reference,
    connectionId: Reference,
    modelId: ModelIdSchema,
  })
  .strict()
  .readonly();
export type HarnessNextSelection = z.infer<typeof HarnessNextSelectionSchema>;

/** Explicit placement and selection revision travel together. Null selects the
 * native strategy; omission lets existing native clients retain their contract.
 * The admission owner validates revision/eligibility and resolves runtime pins. */
export const HarnessAdmissionSelectionSchema = z
  .object({
    environmentId: Reference,
    selectionRevision: z.number().int().safe().nonnegative(),
    selection: HarnessNextSelectionSchema.nullable(),
  })
  .strict()
  .readonly();
export type HarnessAdmissionSelection = z.infer<
  typeof HarnessAdmissionSelectionSchema
>;

// Only harnesses with a bounded, noninteractive Desktop runner can own a turn.
export function supportsDeviceChat(harness: string) {
  return harness === "codex" || harness === "claude" || harness === "opencode";
}

// A per-send CLI route uses the installed agent's account. It cannot name a
// provider vault record or change a saved harness binding.
export function deviceChatSelection(harness: string, modelId: string): HarnessNextSelection {
  if (!supportsDeviceChat(harness)) throw new Error("No device chat adapter");
  return HarnessNextSelectionSchema.parse({
    harness, modelId, instanceId: "desktop-cli", connectionId: "cli-managed",
  });
}

// Installed CLI chats run under the local turn owner, without a persisted
// harness process binding. Route admission, controls and recovery together.
export function usesHarnessBinding(selection?: HarnessNextSelection | null): boolean {
  return selection != null && !isDeviceChat(selection);
}

export function isDeviceChat(selection?: HarnessNextSelection | null): selection is HarnessNextSelection {
  return selection?.instanceId === "desktop-cli" && selection.connectionId === "cli-managed" &&
    supportsDeviceChat(selection.harness);
}
