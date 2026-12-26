import { outcome } from "./SubagentActivity.js";
import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

export interface Task {
  id: string;
  name: string;
  location: string;
  status: string;
  updatedAt: string;
  preview?: string;
  agent: Subagent;
}

export const sections = ["Needs attention", "Working", "Done"] as const;
export function category(task: Task) {
  if (task.status === "Completed") return "Done";
  if (["Working", "Preparing", "Running", "Queued"].includes(task.status)) return "Working";
  return "Needs attention";
}

const providers = { native: "Native", codex: "Codex", opencode: "OpenCode" };

export function useTaskDirectory() {
  const workspace = useSubagentWorkspace();
  const tasks: Task[] = [];
  for (const agent of workspace?.agents ?? []) {
    const { report } = agent;
    tasks.push({ id: agent.id, name: agent.name, status: outcome(agent), agent,
      location: providers[report.provider], updatedAt: report.lastObservedAt, preview: report.replies.at(-1)?.text });
  }
  tasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const groups = sections.map(name => ({ name, rows: tasks.filter(task => category(task) === name) }))
    .filter(group => group.rows.length);
  return { workspace, tasks, groups };
}
