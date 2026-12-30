import { z } from "zod";

// Resource budgets are per workspace, independent of the skills it contains.
export const localSkillLimits = Object.freeze({
  discovered: 256, installed: 256, importBytes: 96 * 1024, storageBytes: 1024 * 1024,
});

export const SkillName = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64);
const definition = z.object({
  name: SkillName,
  description: z.string().trim().min(1).max(1024),
  body: z.string().trim().min(1).max(65536).refine(text => !text.includes("\0")),
  agent: z.enum(["plan", "build"]).optional(),
  argumentHint: z.string().max(160).optional(),
}).strict();

export const SkillBundle = z.object({
  name: SkillName,
  skills: z.array(definition.extend({ implicit: z.boolean().optional() })).max(localSkillLimits.installed).optional(),
  commands: z.array(definition).max(localSkillLimits.installed).optional(),
}).strict();
