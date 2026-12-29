import { z } from "zod";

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
  skills: z.array(definition.extend({ implicit: z.boolean().optional() })).max(24).optional(),
  commands: z.array(definition).max(24).optional(),
}).strict();
