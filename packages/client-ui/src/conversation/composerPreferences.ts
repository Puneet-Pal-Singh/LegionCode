import { z } from "zod";
import { preferenceStore } from "../settings/preferenceStore.js";

const schema = z.object({
  plainTextComposer: z.boolean().catch(true),
  showContextWindowUsage: z.boolean().catch(false),
  sendShortcut: z.enum(["enter", "modifier_enter"]).catch("enter"),
  followUpBehavior: z.enum(["queue", "steer"]).catch("queue"),
});

export type ComposerPreferences = Readonly<z.infer<typeof schema>>;

const preferences = preferenceStore<ComposerPreferences>(
  "legioncode:composer-preferences",
  schema.parse({}),
  (raw) => schema.parse(JSON.parse(raw)),
);

export const readComposerPreferences = preferences.read;
export const useComposerPreferences = preferences.useValue;
export const resetComposerPreferences = preferences.reset;

export function updateComposerPreferences(patch: Partial<ComposerPreferences>): void {
  preferences.write({ ...preferences.read(), ...patch });
}
