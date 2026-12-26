import { LocalWorkspaceGrantSchema } from "@repo/platform-protocol";
import { z } from "zod";

export const SkillName = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64);
const EntryName = z.string().regex(/^\/?[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64);
const definition = z.object({
  name: SkillName,
  description: z.string().trim().min(1).max(1024),
  body: z.string().trim().min(1).max(65536).refine(text => !text.includes("\0")),
  agent: z.enum(["plan", "build"]).optional(),
  argumentHint: z.string().max(160).optional(),
}).strict();

export const SkillBundle = z.object({
  name: SkillName,
  skills: z.array(definition.extend({ implicit: z.boolean().optional() })).max(24).optional(),
  commands: z.array(definition).max(24).optional(),
}).strict();

const scope = LocalWorkspaceGrantSchema.pick({ workspaceId: true, grantedAt: true });
export const LocalSkillsParamsSchema = z.discriminatedUnion("action", [
  scope.extend({ action: z.literal("inspect"), text: z.string().max(98304) }).strict(),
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
  }).strict()).max(195),
  proposal: SkillBundle.optional(),
  installed: z.array(z.object({ id: SkillName, names: z.array(EntryName).max(48) })).max(24).optional(),
  incomplete: z.boolean(),
  preview: z.string().max(8192).optional(),
}).strict();

export type LocalSkillsParams = z.infer<typeof LocalSkillsParamsSchema>;
export type LocalSkillsResult = z.infer<typeof LocalSkillsResultSchema>;
export type SkillSummary = LocalSkillsResult["skills"][number];
