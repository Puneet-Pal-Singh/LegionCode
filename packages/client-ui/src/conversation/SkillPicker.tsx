import { useAppAccount } from "../account/AccountProvider.js";
import { cloudSkills, listPersonalSkills, personalReference } from "@legioncode/sdk/cloud-skills";
import { ComposerSuggestions } from "./ComposerSuggestions.js";
import { useCallback, useRef, useEffect, useId, useState, type RefObject, type KeyboardEvent } from "react";
import { Blocks, BookOpen, Globe, Folder, Settings, User, type LucideIcon } from "lucide-react";
import {
  completionNamespace, completionRows, findCompletion, replaceCompletion,
  type CatalogItems, type Completion, type ComposerSources,
} from "./composerCompletions.js";

function useCatalog<T>(load: (() => Promise<CatalogItems<T>>) | undefined, session: string) {
  const [result, setResult] = useState<{
    load: NonNullable<typeof load>; session: string; items?: T[]; warning?: string;
  }>();
  const current = result && result.load === load && result.session === session ? result : undefined;
  if (result && !current) setResult(undefined);
  useEffect(() => {
    if (!load) return;
    let active = true;
    void Promise.resolve().then(load).then(
      catalog => {
        if (!active) return;
        const loaded = Array.isArray(catalog) ? { items: catalog } : catalog;
        setResult({ ...loaded, load, session });
      },
      () => { if (active) setResult({ load, session }); },
    );
    return () => { active = false; };
  }, [load, session]);
  return {
    items: current?.items ?? [],
    warning: current?.warning,
    loading: Boolean(load && !current),
    failed: Boolean(current && !current.items),
  };
}

const hosted = cloudSkills.filter(skill => skill.userInvocable);

function badgeIcon(badge: string): LucideIcon {
  if (badge === "WebMCP") return Globe;
  if (badge === "MCP" || badge === "Plugin") return Blocks;
  if (badge === "App Skill") return Blocks;
  if (badge === "System Skill") return Settings;
  if (badge === "Repo Skill") return Folder;
  if (badge === "Personal Skill") return User;
  return BookOpen;
}

export function useSkillPicker(
  { cloudSkillsEnabled, loadSkills, loadMcpTools, onAttachMcpTool, composerCommands = [] }: ComposerSources,
  anchor: RefObject<HTMLElement | null>, session: string, input: string, caret: number, focused: boolean,
  insert: (value: string, position: number) => void,
) {
  const id = useId();
  const [dismissed, dismiss] = useState("");
  const [navigation, navigate] = useState({ key: "", row: "" });
  const token = focused ? findCompletion(input, caret) : undefined;
  const key = token ? JSON.stringify([session, token]) : "";
  const needsWorkspace = !cloudSkillsEnabled && !loadSkills && composerCommands.some(command => command.name === "skills" || command.name === "mcp");
  const open = Boolean(key && key !== dismissed &&
    (cloudSkillsEnabled || loadSkills || needsWorkspace || loadMcpTools || (token?.slash && composerCommands.length)));

  if (key !== dismissed && dismissed) dismiss("");
  if (key !== navigation.key && navigation.key) navigate({ key: "", row: "" });

  const namespace = token && completionNamespace(token);
  const skills = useCatalog(open && namespace !== "mcp" ? loadSkills : undefined, session);
  const account = useAppAccount();
  const active = useRef(account);
  active.current = account;
  const loadPersonal = useCallback(async () => {
    const client = active.current!.cloudClient();
    return (await listPersonalSkills(client)).map(skill => ({
      ...skill, reference: personalReference(skill.name), source: "Account", scope: "personal",
    }));
  }, []);
  const personal = useCatalog(open && namespace !== "mcp" && account && !account.offline && (cloudSkillsEnabled || loadSkills)
    ? loadPersonal : undefined, JSON.stringify([session, account?.user.id]));
  const tools = useCatalog(open && namespace !== "skill" ? loadMcpTools : undefined, session);
  const rows = open && token
    ? completionRows(token, composerCommands, [...personal.items, ...(cloudSkillsEnabled ? hosted : []), ...skills.items], tools.items, onAttachMcpTool) : [];
  const loading = personal.loading || skills.loading || tools.loading;
  const index = navigation.key === key ? Math.max(0, rows.findIndex(row => row.id === navigation.row)) : 0;
  const activeId = rows[index] ? id + "-" + index : undefined;
  function select(row: Completion) {
    if (!token) return;
    const { value, position } = replaceCompletion(input, token, row.run ? "" : row.insertion ?? row.label);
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

  const showWorkspaceHint = needsWorkspace && !rows.length && (!token?.slash || namespace === "skill");
  const showMcpHint = namespace === "mcp" && !rows.length && composerCommands.some(command => command.name === "mcp");
  const unavailable = [personal.failed && "Personal skills", skills.failed && "Skills", tools.failed && "MCP tools"].filter(Boolean).join(" and ");
  const warning = [unavailable && unavailable + " unavailable.", tools.warning].filter(Boolean).join(" ");
  return {
    handle, activeId, listId: open ? id : undefined,
    popup: open && (
      <ComposerSuggestions anchor={anchor} id={id} label={token?.slash ? "Commands" : "Skills and tools"}
        activeId={activeId} loading={loading}>
          {rows.map((row, i) => {
            const Icon = badgeIcon(row.badge);
            return (
              <button key={row.id} type="button" role="option" id={id + "-" + i}
                aria-selected={index === i} tabIndex={-1} title={row.label + " · " + row.description}
                onClick={() => select(row)}>
                <bdi className="max-w-[55%] shrink-0 truncate font-medium">
                  {row.displayName && token?.slash && <span className="text-zinc-400">/skill:</span>}
                  {row.displayName ?? row.label}
                </bdi>
                <span className="min-w-0 flex-1 truncate text-zinc-400">{row.description}</span>
                {row.badge !== "Command" && <span className="lc-composer-suggestion-badge" aria-label={row.badge}>
                  <Icon aria-hidden size={12} /><span>{row.pluginTitle ? "From " + row.pluginTitle : token?.slash ? row.badge.replace(/ Skill$/, "") : row.badge}</span>
                </span>}
              </button>
            );
          })}
        {(warning || showWorkspaceHint || loading || !rows.length) && <div role="status" className="px-2.5 py-2 text-xs text-zinc-400">
          {warning ? warning : loading ? "Loading suggestions…"
            : showWorkspaceHint ? "Choose a project to browse skills."
            : showMcpHint ? "No matching tools. Use /mcp to browse servers." : "No matching suggestions"}
        </div>}
      </ComposerSuggestions>
    ),
  };
}
