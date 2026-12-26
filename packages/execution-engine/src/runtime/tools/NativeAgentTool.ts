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

export function parseAgentTasks(input: unknown): NativeAssignment[] {
  const parsed = nativeAgentTool.parameters.safeParse(input);
  if (parsed.success) {
    const { tasks } = parsed.data;
    const names = new Set(tasks.map(({ name }) => name.toLowerCase()));
    const goals = new Set(tasks.map(({ task }) => task.normalize("NFKC").replace(/\s+/gu, " ").toLowerCase()));
    if (names.size === tasks.length && goals.size === tasks.length) return tasks;
  }
  throw new RuntimeKernelError("invalid_tool_input", "Expected 1-3 distinct named tasks with bounded evidence.");
}
