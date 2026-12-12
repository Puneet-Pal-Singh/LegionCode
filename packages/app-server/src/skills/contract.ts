import { LocalWorkspaceGrantSchema } from "@repo/platform-protocol";
import { z } from "zod";

export const SkillName = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64);
const EntryName = z.string().regex(/^\/?[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64);
const scope = LocalWorkspaceGrantSchema.pick({ workspaceId: true, grantedAt: true });
export const LocalSkillsParamsSchema = z.discriminatedUnion("action", [
  scope.extend({ action: z.literal("list"), refresh: z.boolean().optional() }).strict(),
  scope.extend({ action: z.literal("preview"), name: EntryName }).strict(),
  scope.extend({ action: z.literal("set"), name: EntryName, enabled: z.boolean() }).strict(),
]);

export const LocalSkillsResultSchema = z.object({
  skills: z.array(z.object({
    name: EntryName,
    description: z.string().min(1).max(1024),
    source: z.enum(["LegionCode", "Agents", "Claude", "OpenCode", "Codex", "OpenCode config", "System", "App"]),
    scope: z.enum(["project", "personal", "app"]),
    displayName: z.string().max(96).optional(),
    shadowed: z.number().int().positive().optional(),
    userInvocable: z.boolean().optional(),
    agent: z.enum(["plan", "build"]).optional(),
    argumentHint: z.string().max(160).optional(),
    implicit: z.boolean(),
    enabled: z.boolean(),
  }).strict()).max(131),
  incomplete: z.boolean(),
  preview: z.string().max(8192).optional(),
}).strict();

export type LocalSkillsParams = z.infer<typeof LocalSkillsParamsSchema>;
export type LocalSkillsResult = z.infer<typeof LocalSkillsResultSchema>;
export type SkillSummary = LocalSkillsResult["skills"][number];
