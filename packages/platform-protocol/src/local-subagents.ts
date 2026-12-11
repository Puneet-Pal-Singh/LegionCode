/** Only explicit leading mentions delegate. Quoted text and file mentions in a
 * normal message never change the execution profile. */
export const LOCAL_SUBAGENT_ROLES = {
  explore: { name: "Explorer", description: "Trace code and find evidence" },
  review: { name: "Reviewer", description: "Find bugs and edge cases" },
  plan: { name: "Planner", description: "Compare options and outline steps" },
} as const;

export type LocalSubagentRole = keyof typeof LOCAL_SUBAGENT_ROLES;

const SOURCE = /\.(?:[cm]?[jt]sx?|py|go|rs|java|c|cpp|h|swift|kt|rb|php|css|scss|vue|svelte|html|md|sql|toml|json)$/iu;
const PRIVATE = /(?:^|\/)(?:\.|node_modules\/)|(?:secret|credential|private[-_]?key|password|token[s]?\.)/iu;

export function isSubagentSource(path: string) {
  return /^[\w./-]+$/u.test(path) && SOURCE.test(path) && !PRIVATE.test(path) &&
    !path.startsWith("/") && !path.includes("//");
}

export function parseLocalSubagents(prompt: string) {
  const roles = new Set<LocalSubagentRole>();
  let task = prompt.trimStart();
  for (;;) {
    const mention = /^@([a-z]+)(?:\s+|$)/iu.exec(task);
    if (!mention) break;
    const role = mention[1]!.toLowerCase();
    if (!Object.hasOwn(LOCAL_SUBAGENT_ROLES, role)) break;
    roles.add(role as LocalSubagentRole);
    task = task.slice(mention[0].length);
  }
  const files = new Set<string>();
  if (roles.size) {
    for (const match of task.matchAll(/(?:^|\s)@([\w./-]+\.[a-z0-9]+)(?=[\s,;:!?)\]]|\.(?:\s|$)|$)/giu)) {
      files.add(match[1]!);
    }
  }
  return { roles: [...roles], task, files: [...files] };
}
