import type { SkillSummary } from "./contract.js";

// Explicit only. Project and personal definitions with the same name win.
const definitions = [
  {
    name: "explain-code", displayName: "Explain code",
    description: "Trace how code works from entry point to result.",
    body: "Trace the requested behavior in the current workspace. Explain the entry point, key decisions and observable result with file references. Include a concrete example and identify any assumption you could not verify. Do not edit files.",
  },
  {
    name: "review-changes", displayName: "Review changes",
    description: "Check the current changes for regressions and missing behavior.",
    body: "Review the requested changes against their intended behavior. Prioritize reproducible regressions and data loss. Give a file location, trigger, impact and suggested fix for each finding. If no findings remain, describe verification gaps. Do not change the working tree.",
  },
  {
    name: "handoff", displayName: "Thread handoff",
    description: "Summarize decisions, changes and remaining work for a new task.",
    body: "Write a compact handoff based on this conversation. State the user goal, constraints, changes made, checks actually run and unresolved work. Keep secrets and private data out. Do not perform new actions.",
  },
];
export const appSkills: Array<Omit<SkillSummary, "enabled"> & { body: string }> =
  definitions.map(skill => ({ ...skill, scope: "app", source: "App", implicit: false }));
