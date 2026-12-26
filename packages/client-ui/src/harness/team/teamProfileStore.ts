import { containsTeamCredential, HarnessKindSchema, ModelIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { preferenceStore } from "../../settings/preferenceStore.js";
import { isReservedName, type TeamModel } from "./assignments.js";

export const profileLimit = 16;
export const nameLimit = 24;

function safeLabel(value: string) {
  return !containsTeamCredential(value) &&
    !/(?:^|[./:_-])(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA|AIza|bearer|password|secret|token|api[-_]?key)/iu.test(value);
}

export const nickname = z.string().min(2).max(nameLimit)
  .regex(/^[a-z][a-z0-9_-]*$/i)
  .refine(value => safeLabel(value) && !isReservedName(value.toLowerCase()));

const profile = z.object({
  name: nickname,
  harness: HarnessKindSchema,
  modelId: z.string().min(1).max(256).refine(value => safeLabel(value) && ModelIdSchema.safeParse(value).success),
}).strict();

export type TeamProfile = Readonly<z.infer<typeof profile>>;

const list = z.array(profile).max(profileLimit).refine(items =>
  new Set(items.map(item => item.name.toLowerCase())).size === items.length);

const store = preferenceStore<readonly TeamProfile[]>("legioncode:team-profiles", [], raw =>
  raw.length > 8192 ? [] : list.parse(JSON.parse(raw)));

export const useTeamProfiles = store.useValue;
export const resetTeamProfiles = store.reset;

export function saveProfile(name: string, { harness, modelId }: TeamModel, editing?: TeamProfile) {
  const items = store.read();
  if (editing && !items.includes(editing)) return "This nickname changed. Cancel and edit it again.";
  const next = { name, harness, modelId };
  const result = list.safeParse(editing ? items.map(item => item === editing ? next : item) : [...items, next]);
  if (!result.success) return "Use a unique nickname and a connected model without sensitive information.";
  store.write(result.data);
}

export function removeProfile(item: TeamProfile) {
  store.write(store.read().filter(other => other !== item));
}
