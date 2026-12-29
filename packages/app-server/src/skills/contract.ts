import { appSkills } from "@repo/platform-protocol/app-skills";
import { LocalWorkspaceGrantSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { SkillBundle, SkillName, localSkillLimits } from "@repo/platform-protocol/skills";
export { SkillBundle, SkillName, localSkillLimits };

const EntryName = z.union([
  z.string().regex(/^\/?[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64),
  z.string().max(129).refine(value => {
    const parts = value.split(":");
    return parts.length === 2 && parts.every(part => SkillName.safeParse(part).success);
  }),
]);
const scope = LocalWorkspaceGrantSchema.pick({ workspaceId: true, grantedAt: true });
export const LocalSkillsParamsSchema = z.discriminatedUnion("action", [
  scope.extend({ action: z.literal("inspect"), text: z.string().max(localSkillLimits.importBytes).refine(text => new TextEncoder().encode(text).length <= localSkillLimits.importBytes) }).strict(),
  scope.extend({ action: z.literal("install"), bundle: SkillBundle }).strict(),
  scope.extend({ action: z.literal("remove"), id: SkillName }).strict(),
  scope.extend({ action: z.literal("list"), refresh: z.boolean().optional() }).strict(),
  scope.extend({ action: z.literal("preview"), name: EntryName }).strict(),
  scope.extend({ action: z.literal("set"), name: EntryName, enabled: z.boolean() }).strict(),
]);

export const LocalSkillsResultSchema = z.object({
  skills: z.array(z.object({
    name: EntryName,
    description: z.string().min(1).max(1024),
    source: z.enum(["LegionCode", "Agents", "Claude", "OpenCode", "Codex", "OpenCode config", "System", "App", "Plugin"]),
    scope: z.enum(["project", "personal", "app"]),
    plugin: SkillName.optional(),
    displayName: z.string().max(96).optional(),
    shadowed: z.number().int().positive().optional(),
    userInvocable: z.boolean().optional(),
    agent: z.enum(["plan", "build"]).optional(),
    argumentHint: z.string().max(160).optional(),
    implicit: z.boolean(),
    enabled: z.boolean(),
  }).strict()).max(localSkillLimits.discovered + localSkillLimits.installed + appSkills.length),
  proposal: SkillBundle.optional(),
  installed: z.array(z.object({ id: SkillName, names: z.array(EntryName).max(localSkillLimits.installed) })).max(localSkillLimits.installed).optional(),
  incomplete: z.boolean(),
  preview: z.string().max(8192).optional(),
}).strict();

export type LocalSkillsParams = z.infer<typeof LocalSkillsParamsSchema>;
export type LocalSkillsResult = z.infer<typeof LocalSkillsResultSchema>;
export type SkillSummary = LocalSkillsResult["skills"][number];
