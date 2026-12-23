import { z } from "zod";
import { HarnessKindSchema, type HarnessKind } from "@repo/platform-protocol";
import { preferenceStore } from "./preferenceStore.js";

// Device defaults only. Accounts, secrets and workspace connections stay with the host.
const options = z.object({
  model: z.string().max(192).optional(),
  review: z.boolean().optional(),
  fresh: z.boolean().optional(),
});
const schema = z.record(HarnessKindSchema, options);
const store = preferenceStore<z.infer<typeof schema>>(
  "legioncode:cloud-agent-preferences",
  {},
  raw => schema.parse(JSON.parse(raw)),
);

export const resetCloudAgentPreferences = store.reset;
export const useCloudAgentPreferences = store.useField;

export function updateCloudAgentPreferences(kind: HarnessKind, patch: z.infer<typeof options>) {
  const current = store.read();
  store.write({ ...current, [kind]: { ...current[kind], ...patch } });
}
