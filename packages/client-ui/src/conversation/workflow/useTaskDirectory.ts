import { useContext } from "react";
import { useThreadNavigation } from "../../navigation/ThreadNavigation.js";
import { CloudWorkerHost } from "../hosted/CloudWorkers.js";
import { cloudChildren, workerTitle, type LocalChildLink } from "../hosted/cloudDispatch.js";
import { outcome } from "./SubagentActivity.js";
import { useSubagentWorkspace, type Subagent } from "./SubagentWorkspace.js";

export interface Task {
  id: string;
  name: string;
  location: string;
  status: string;
  updatedAt: string;
  preview?: string;
  agent?: Subagent;
  open?: () => void;
  answerKey?: string;
  readAnswer?: LocalChildLink["readAnswer"];
}

export const sections = ["Needs attention", "Working", "Done"] as const;
export function category(task: Task) {
  if (task.status === "Completed") return "Done";
  if (["Working", "Preparing", "Running", "Queued"].includes(task.status)) return "Working";
  return "Needs attention";
}

function label(status: string) {
  return status.replaceAll("_", " ").replace(/^./, c => c.toUpperCase());
}

const providers = { native: "Native", codex: "Codex", opencode: "OpenCode" };

export function useTaskDirectory() {
  const workspace = useSubagentWorkspace();
  const context = useContext(CloudWorkerHost);
  const host = workspace?.workerHost === undefined ? context : workspace.workerHost;
  const navigation = useThreadNavigation();
  const tasks: Task[] = [];
  for (const agent of workspace?.agents ?? []) {
    const { report } = agent;
    tasks.push({ id: agent.id, name: agent.name, status: outcome(agent), agent,
      location: providers[report.provider], updatedAt: report.lastObservedAt, preview: report.replies.at(-1)?.text });
  }
  for (const child of workspace?.localChildren ?? []) {
    tasks.push({ ...child, name: child.title, location: "Local", status: label(child.status),
      preview: navigation?.replies.get(child.id) });
  }
  if (host) for (const chat of cloudChildren(host)) {
    const result = workspace?.results?.[chat.id];
    const saved = !chat.activeRunId && result && result.turn === chat.lastTerminalTurnId ? result : undefined;
    const status = chat.waitingForInputTurnId ? "Waiting for input" : saved?.outcome ??
      label(chat.status === "idle" ? chat.lastTerminalTurn?.outcome ?? "idle" : chat.status);
    tasks.push({ id: chat.id, name: workerTitle(chat), location: "Cloud", status,
      updatedAt: chat.updatedAt, open: () => host.open(chat.id), preview: saved?.answer || saved?.issue || undefined });
  }
  tasks.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const groups = sections.map(name => ({ name, rows: tasks.filter(task => category(task) === name) }))
    .filter(group => group.rows.length);
  return { workspace, tasks, groups };
}
