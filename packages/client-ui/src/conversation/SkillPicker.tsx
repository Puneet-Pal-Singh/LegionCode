import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { Blocks, BookOpen, Command, Globe, Folder, Settings, User, type LucideIcon } from "lucide-react";
import {
  completionNamespace, completionRows, findCompletion, replaceCompletion,
  type Completion, type ComposerSources,
} from "./composerCompletions.js";

function useCatalog<T>(load: (() => Promise<T[]>) | undefined, session: string) {
  const [result, setResult] = useState<{ load: () => Promise<T[]>; session: string; items?: T[] }>();
  const current = result && result.load === load && result.session === session ? result : undefined;
  if (result && !current) setResult(undefined);
  useEffect(() => {
    if (!load) return;
    let active = true;
    void Promise.resolve().then(load).then(
      items => { if (active) setResult({ load, session, items }); },
      () => { if (active) setResult({ load, session }); },
    );
    return () => { active = false; };
  }, [load, session]);
  return { items: current?.items ?? [], loading: Boolean(load && !current), failed: Boolean(current && !current.items) };
}

function badgeIcon(badge: string): LucideIcon {
  if (badge === "Command") return Command;
  if (badge === "WebMCP") return Globe;
  if (badge === "MCP") return Blocks;
  if (badge === "App Skill") return Blocks;
  if (badge === "System Skill") return Settings;
  if (badge === "Project Skill") return Folder;
  if (badge === "Personal Skill") return User;
  return BookOpen;
}

export function useSkillPicker(
  { loadSkills, loadMcpTools, onAttachMcpTool, composerCommands = [] }: ComposerSources,
  session: string, input: string, caret: number, focused: boolean,
  insert: (value: string, position: number) => void,
) {
  const id = useId();
  const [dismissed, dismiss] = useState("");
  const [navigation, navigate] = useState({ key: "", row: "" });
  const token = focused ? findCompletion(input, caret) : undefined;
  const key = token ? JSON.stringify([session, token]) : "";
  const toolsEnabled = loadMcpTools && onAttachMcpTool;
  const needsWorkspace = !loadSkills && composerCommands.some(command => command.name === "skills");
  const open = Boolean(key && key !== dismissed &&
    (loadSkills || needsWorkspace || toolsEnabled || (token?.slash && composerCommands.length)));

  if (key !== dismissed && dismissed) dismiss("");
  if (key !== navigation.key && navigation.key) navigate({ key: "", row: "" });

  const namespace = token && completionNamespace(token);
  const skills = useCatalog(open && namespace !== "mcp" ? loadSkills : undefined, session);
  const tools = useCatalog(open && toolsEnabled && namespace !== "skill" ? loadMcpTools : undefined, session);
  const rows = open && token
    ? completionRows(token, composerCommands, skills.items, tools.items, onAttachMcpTool) : [];
  const loading = skills.loading || tools.loading;
  const index = navigation.key === key ? Math.max(0, rows.findIndex(row => row.id === navigation.row)) : 0;
  const activeId = rows[index] ? id + "-" + index : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  function select(row: Completion) {
    if (!token) return;
    const { value, position } = replaceCompletion(input, token, row.run ? "" : row.label);
    // Before punctuation the caret still touches the inserted mention.
    // Completing it should close the menu even if the text did not change.
    const completed = !row.run && findCompletion(value, position);
    if (completed) dismiss(JSON.stringify([session, completed]));
    insert(value, position);
    row.run?.();
  }

  function handle(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
    if (event.key === "Escape") dismiss(key);
    else if (rows.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      navigate({ key, row: rows[(index + delta + rows.length) % rows.length]!.id });
    } else if (event.key === "Tab" || event.key === "Enter") {
      const row = rows[index];
      if (!row && (!loading || event.key === "Tab")) return false;
      // Keep fast typing from selecting a tool while a better skill match
      // is still loading. Explicitly navigated rows keep their identity.
      const settling = loading && row?.badge !== "Command" && navigation.key !== key;
      if (row && !event.repeat && !settling) select(row);
    } else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  const showWorkspaceHint = needsWorkspace && (!token?.slash || namespace === "skill");
  const unavailable = [skills.failed && "Skills", tools.failed && "MCP tools"].filter(Boolean).join(" and ");
  return {
    handle, activeId, listId: open ? id : undefined,
    popup: open && (
      <div className="ui-surface-popover absolute inset-x-5 bottom-full z-30 mb-2 overflow-hidden rounded-xl border border-white/10 bg-zinc-900 p-1.5 shadow-xl">
        <div id={id} role="listbox" aria-label={token?.slash ? "Commands" : "Skills and tools"}
          aria-busy={loading} className="max-h-[min(23rem,42dvh)] overflow-y-auto overscroll-contain">
          {rows.map((row, i) => {
            const Icon = badgeIcon(row.badge);
            return (
              <button key={row.id} type="button" role="option" id={id + "-" + i}
                aria-selected={index === i} tabIndex={-1} title={row.label + " · " + row.description}
                onMouseDown={event => event.preventDefault()} onClick={() => select(row)}
                className={"flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm " +
                  (index === i ? "bg-white/10 text-white" : "text-zinc-200 hover:bg-white/5")}>
                <bdi className="max-w-[55%] shrink-0 truncate font-medium">
                  {row.displayName && token?.slash && <span className="text-zinc-400">/skill:</span>}
                  {row.displayName ?? row.label}
                </bdi>
                <span className="min-w-0 flex-1 truncate text-xs text-zinc-400">{row.description}</span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white/5 px-1.5 py-0.5 text-[11px] text-zinc-400">
                  <Icon aria-hidden size={12} />{token?.slash ? row.badge.replace(/ Skill$/, "") : row.badge}
                </span>
              </button>
            );
          })}
        </div>
        {(unavailable || showWorkspaceHint || loading || !rows.length) && <div role="status" className="px-2.5 py-2 text-xs text-zinc-400">
          {unavailable ? unavailable + " unavailable" : loading ? "Loading suggestions…"
            : showWorkspaceHint ? "Open a local workspace to choose skills." : "No matching suggestions"}
        </div>}
      </div>
    ),
  };
}
