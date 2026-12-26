import { LocalSubagentAssignmentSchema } from "@repo/platform-protocol";
import { RuntimeKernelError } from "@repo/runtime-kernel";
import { z } from "zod";

const assignment = z.object({
  name: z.string().min(1).max(48).regex(/^[A-Za-z][A-Za-z0-9_-]*$/u),
  task: z.string().max(2_048).trim().min(1),
  evidence: z.string().max(8_192).trim().min(1),
}).strict();

export type NativeAssignment = z.infer<typeof assignment>;

export const nativeAgentTool = {
  description: "Request one batch of 1-3 independent read-only analyses only when explicitly requested by the user or applicable trusted project instructions. Give each a unique short name, distinct task and only the necessary non-sensitive evidence. Children have no tools or conversation history.",
  parameters: z.object({ tasks: z.array(assignment).min(1).max(3) }).strict(),
};

// Stable tool identity lets context accounting reuse the measured system prefix.
export const cloudAgentTool = {
  ...nativeAgentTool,
  description: "Only on explicit request, delegate 1-3 distinct named tasks. Each child can independently inspect this checkout. Pass relevant constraints and non-sensitive evidence, or 'none' if not needed.",
};

function distinct(values: string[]) {
  return new Set(values.map(value => value.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase())).size === values.length;
}

export function validLocalAssignments(inputs: readonly unknown[]) {
  const batch = z.array(LocalSubagentAssignmentSchema).min(1).max(3).safeParse(inputs);
  return batch.success && distinct(batch.data.map(t => t.title)) && distinct(batch.data.map(t => t.task));
}

export function readAgentTasks(input: unknown): NativeAssignment[] | undefined {
  const parsed = nativeAgentTool.parameters.safeParse(input);
  if (parsed.success) {
    const { tasks } = parsed.data;
    if (distinct(tasks.map(t => t.name)) && distinct(tasks.map(t => t.task))) return tasks;
  }
  return undefined;
}

export function parseAgentTasks(input: unknown): NativeAssignment[] {
  const tasks = readAgentTasks(input);
  if (tasks) return tasks;
  throw new RuntimeKernelError("invalid_tool_input", "Expected 1-3 distinct named tasks with bounded evidence.");
}
