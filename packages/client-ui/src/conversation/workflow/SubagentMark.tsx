import { Compass, GitFork, ListTree, ScanSearch } from "lucide-react";
import { LOCAL_SUBAGENT_ROLES, type LocalSubagentRole } from "@repo/platform-protocol";
import { cn } from "../../classnames.js";

const marks = {
  explore: { icon: Compass, color: "bg-sky-400/10 text-sky-300" },
  review: { icon: ScanSearch, color: "bg-amber-400/10 text-amber-300" },
  plan: { icon: ListTree, color: "bg-emerald-400/10 text-emerald-300" },
};
const roles = Object.keys(LOCAL_SUBAGENT_ROLES) as LocalSubagentRole[];

export function SubagentMark({ name }: { name: string }) {
  const role = roles.find((key) => LOCAL_SUBAGENT_ROLES[key].name === name);
  const { icon: Icon, color } = role ? marks[role] : { icon: GitFork, color: "bg-zinc-800 text-zinc-300" };
  return <span aria-hidden className={cn("grid size-7 shrink-0 place-items-center rounded-lg", color)}><Icon size={16} /></span>;
}
