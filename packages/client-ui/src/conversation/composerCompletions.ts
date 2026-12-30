export type Skill = { plugin?: string; pluginTitle?: string; reference?: string; argumentHint?: string; name: string; displayName?: string; description: string; source: string; scope: string };
export type ToolRef = { server: string; tool: string; revision: string };
type Tool = ToolRef & { description: string; origin?: string };
export type ComposerCommand = { name: string; description: string; run: () => void };

// A source may have usable results even when one of its catalogs is offline.
export type CatalogItems<T> = T[] | { items: T[]; warning: string };

export interface ComposerSources {
  cloudSkillsEnabled?: boolean;
  loadSkills?: () => Promise<Skill[]>;
  loadMcpTools?: () => Promise<CatalogItems<Tool>>;
  onAttachMcpTool?: (ref: ToolRef) => void;
  composerCommands?: ReadonlyArray<ComposerCommand>;
}

export function findCompletion(input: string, caret: number) {
  const before = input.slice(0, caret);
  const match = /(?:^|[\s([{])([$/])([\w.:-]{0,256})$/.exec(before);
  if (!match) return;
  const [, trigger, query = ""] = match;
  const start = caret - query.length - 1;
  const rest = input.slice(caret);
  const tail = (/^[\w.:-]*/.exec(rest)?.[0] ?? "").replace(/[.:]+$/, "");
  const token = query + tail;
  const prefix = before.slice(0, start);
  const line = prefix.slice(prefix.lastIndexOf("\n") + 1);
  // Leave filesystem paths, shell expressions, amounts and Markdown code alone.
  if (/^[/\\]/.test(rest.slice(tail.length)) || token.startsWith(".") ||
      /^(?:\s*[$>] |\s*(?:cd|ls|cat|echo|export|sudo|rm|cp|mv|git|npm|pnpm|yarn|bash|sh|curl)\s)/.test(line) ||
      (trigger === "$" && (/^(?:\d+[kKmM]?|[A-Z_][A-Z0-9_]*)$/.test(token) || /^[{(]/.test(rest))) ||
      (prefix.match(/^[ \t]*(?:```|~~~)/gm)?.length ?? 0) % 2 ||
      (line.match(/`+/g)?.length ?? 0) % 2) return;
  return { start, lineStart: !line.trim(), end: caret + tail.length, slash: trigger === "/", query: query.toLowerCase() };
}

type Token = NonNullable<ReturnType<typeof findCompletion>>;

export function replaceCompletion(input: string, token: Token, insertion: string) {
  const left = input.slice(0, token.start);
  const right = input.slice(token.end);
  if (!insertion) {
    const trim = (!left || /\s$/.test(left)) && right.startsWith(" ");
    return { value: left + (trim ? right.slice(1) : right), position: left.length };
  }
  const space = !right || !/^[\s.,:!?;)}\]]/.test(right) ? " " : "";
  const prefix = left + insertion + space;
  return { value: prefix + right, position: prefix.length + Number(right.startsWith(" ")) };
}

function skillBadge({ scope, source }: Skill) {
  if (/^system$/i.test(source)) return "System Skill";
  if (/^app$/i.test(source)) return "App Skill";
  return scope === "project" ? "Repo Skill" : "Personal Skill";
}

export type Completion = {
  id: string;
  label: string;
  insertion?: string;
  displayName?: string;
  description: string;
  pluginTitle?: string;
  badge: string;
  run?: () => void;
};

export function completionNamespace({ slash, query }: Token) {
  return slash ? query.match(/^(skill|mcp):/)?.[1] : undefined;
}

export function completionRows(
  token: Token,
  commands: readonly ComposerCommand[],
  skills: Skill[],
  tools: Tool[],
  attach: ComposerSources["onAttachMcpTool"],
) {
  const { slash, query, lineStart } = token;
  const namespace = completionNamespace(token);
  const search = namespace ? query.slice(namespace.length + 1) : query;
  const matches: Array<{ row: Completion; score: number }> = [];
  function add(row: Completion, name: string, extra = "") {
    if (namespace && !row.label.startsWith("/" + namespace + ":")) return;
    const label = row.label.slice(namespace ? namespace.length + 2 : 1).toLowerCase();
    const short = name.toLowerCase();
    const score = !search || label === search ? 0
      : label.startsWith(search) || short === search ? 1
      : short.startsWith(search) ? 2
      : label.includes(search) ? 3
      : (row.description + " " + extra).toLowerCase().includes(search) ? 4 : -1;
    if (score >= 0) matches.push({ row, score });
  }
  if (slash) {
    const seen = new Set<string>();
    for (const { name, description, run } of commands) {
      if (seen.has(name)) continue;
      seen.add(name);
      add({ id: "command:" + name, label: "/" + name, description, badge: "Command", run }, name);
    }
  }
  for (const skill of skills) {
    if (skill.name.startsWith("/")) {
      if (slash && lineStart && !commands.some(c => "/" + c.name === skill.name)) {
        add({
          id: "custom:" + skill.name, label: skill.name, badge: "Custom",
          description: [skill.argumentHint, skill.description].filter(Boolean).join(" · "),
        }, skill.name.slice(1));
      }
      continue;
    }
    const plugin = skill.source === "Plugin" ? skill.plugin : undefined;
    const short = plugin ? skill.name.split(":").at(-1)! : skill.name;
    const qualified = skill.source === "Account" ? skill.reference!.slice(1) : plugin ? plugin + ":" + short : short;
    const pluginTitle = skill.pluginTitle ?? plugin;
    const title = skill.displayName ?? short;
    add({
      id: "skill:" + (skill.reference ?? qualified), insertion: plugin ? undefined : skill.reference,
      label: (slash || /^\d+[km]?$/.test(skill.name) ? "/skill:" : "$") + qualified,
      description: skill.description, badge: plugin ? "Plugin" : skillBadge(skill), pluginTitle,
      displayName: pluginTitle ? pluginTitle + ": " + title : title,
    }, short, [skill.displayName, skill.source, pluginTitle].join(" "));
  }
  if (attach) {
    for (const { server, tool, revision, description, origin } of tools) {
      add({
        id: JSON.stringify([server, tool, revision]),
        label: (slash ? "/mcp:" : "$") + server + (tool === "*" ? "" : ":" + tool),
        description, badge: origin ? "WebMCP" : "MCP",
        run: () => attach({ server, tool, revision }),
      }, tool);
    }
  }
  return matches.sort((a, b) => a.score - b.score).map(match => match.row);
}
