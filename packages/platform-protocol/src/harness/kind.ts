import { z } from "zod";
export const HarnessKindSchema = z.enum(["codex", "claude", "opencode"]);
export type HarnessKind = z.infer<typeof HarnessKindSchema>;

// Account configuration can precede qualification of an execution host.
export const ConfiguredHarnessKindSchema = HarnessKindSchema.or(z.literal("antigravity"));
export type ConfiguredHarnessKind = z.infer<typeof ConfiguredHarnessKindSchema>;
