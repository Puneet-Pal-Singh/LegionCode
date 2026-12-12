import { commandName } from "./commands.js";
import { homedir } from "node:os";
import { parseDocument } from "yaml";
import { z } from "zod";
import type { LocalWorkspaceFileReader } from "../local-workspace-files.js";
import { SkillName, type SkillSummary } from "./contract.js";

const roots = [
  [".legioncode/skills", "LegionCode"],
  [".agents/skills", "Agents"],
  [".claude/skills", "Claude"],
  [".opencode/skills", "OpenCode"],
  [".codex/skills", "Codex"],
  [".codex/skills/.system", "System"],
  [".config/opencode/skills", "OpenCode config"],
  [".legioncode/commands", "LegionCode"],
  [".agents/commands", "Agents"],
  [".claude/commands", "Claude"],
  [".opencode/commands", "OpenCode"],
  [".codex/prompts", "Codex"],
  [".config/opencode/commands", "OpenCode config"],
] as const;

export const header = z.object({
  agent: z.enum(["plan", "build"]).optional(),
  "argument-hint": z.string().optional(),
  name: SkillName.optional(),
  description: z.string().trim().min(1).max(1024).optional(),
  "user-invocable": z.boolean().optional(),
  "disable-model-invocation": z.boolean().optional(),
});
const policy = z.object({
  interface: z.object({ display_name: z.string().optional() }).nullish(),
  policy: z.object({ allow_implicit_invocation: z.boolean().optional() }).optional(),
  allow_implicit_invocation: z.boolean().optional(),
});

export function yaml(text: string) {
  if (text.length > 8192) throw new Error("Skill metadata too large");
  const doc = parseDocument(text, { logLevel: "silent", prettyErrors: false });
  if (doc.errors.length || doc.warnings.length) throw new Error("Invalid skill metadata");
  return doc.toJS({ maxAliasCount: 0 }) as unknown;
}

export function redactHome(text: string) {
  return text.replaceAll(homedir(), "~").replace(/\/(?:Users|home)\/[^/\s]+/g, "~");
}

export type SkillLocation = Pick<SkillSummary, "scope" | "source"> & { directory: string; file: string };
export type SkillEntry = SkillLocation & Omit<SkillSummary, "enabled">;
export type SkillReaders = Record<"project" | "personal", LocalWorkspaceFileReader>;

type Page = Awaited<ReturnType<LocalWorkspaceFileReader["listDirectory"]>>;

export async function readSkill(readers: SkillReaders, location: SkillLocation, signal: AbortSignal, listed?: Page) {
  const { directory, file, scope, source } = location;
  if (scope === "app") return;
  const reader = readers[scope];
  const read = async (path: string, limit: number) => {
    const file = await reader.readBytes({ path, signal });
    if (file.path !== path || file.content.length > limit || file.content.includes(0))
      throw new Error("Invalid skill file");
    return new TextDecoder("utf-8", { fatal: true }).decode(file.content);
  };
  const page = listed ?? await reader.listDirectory({ path: directory, signal });
  const md = page.entries.find(e => e.name === file);
  if (page.truncated || md?.kind !== "file" || md.bytes > 65536) return;
  const content = (await read(directory + "/" + file, 65536)).replaceAll("\r\n", "\n");
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(content);
  const command = /^(?:\.config\/opencode|\.[a-z]+)\/(commands|prompts)(?:\/|$)/.test(directory);
  if (!match && (!command || content.startsWith("---"))) return;
  const data = header.parse(match ? yaml(match[1]!) : {});
  if (!command && (!data.name || !data.description)) return;
  const name = command ? commandName(data.name ?? file.replace(/\.md$/i, "")) : data.name!;
  const body = content.slice(match?.[0].length ?? 0).trim();
  if (!body) return;
  let displayName: string | undefined;
  let implicit = !command && !data["disable-model-invocation"];
  const agents = page.entries.find(e => e.name === "agents");
  if (file === "SKILL.md" && agents) {
    if (agents.kind !== "directory") return;
    const files = await reader.listDirectory({ path: directory + "/agents", signal });
    const config = files.entries.find(e => e.name === "openai.yaml");
    if (files.truncated) return;
    if (config) {
      if (config.kind !== "file" || config.bytes > 8192) return;
      const flags = policy.parse(yaml(await read(directory + "/agents/openai.yaml", 8192)));
      displayName = flags.interface?.display_name?.replace(/\s+/g, " ").trim().slice(0, 96) || undefined;
      implicit = implicit && flags.policy?.allow_implicit_invocation !== false && flags.allow_implicit_invocation !== false;
    }
  }
  const entry: SkillEntry = {
    directory, file, scope, source, implicit, name, agent: data.agent,
    argumentHint: data["argument-hint"] && redactHome(data["argument-hint"].slice(0, 160)), displayName: displayName && redactHome(displayName),
    userInvocable: data["user-invocable"] !== false,
    description: redactHome((data.description ?? "Custom command").replace(/\s+/g, " ")),
  };
  return { entry, body };
}

// Walk only recognised roots. Stop at a skill boundary so supporting Markdown
// never becomes a second skill. Bound directory probes even in empty trees.
export async function discoverSkills(readers: SkillReaders, signal: AbortSignal) {
  const locations: { location: SkillLocation; page: Page }[] = [];
  let incomplete = false;
  for (const scope of ["project", "personal"] as const) {
    let budget = 160;
    for (const [root, source] of roots) {
      if (scope === "project" && (source === "OpenCode config" || source === "System")) continue;
      const queue: Array<{ directory: string; depth: number }> = [{ directory: root, depth: 0 }];
      while (queue.length) {
        signal.throwIfAborted();
        if (--budget < 0 || locations.length >= 128) { incomplete = true; break; }
        const { directory, depth } = queue.shift()!;
        try {
          const page = await readers[scope].listDirectory({ path: directory, signal });
          incomplete ||= page.truncated;
          if (page.truncated || page.path !== directory) continue;
          if (page.entries.some(item => item.name === "SKILL.md")) {
            locations.push({ location: { directory, file: "SKILL.md", scope, source }, page });
            continue;
          }
          for (const item of page.entries) {
            if (!/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/.test(item.name)) continue;
            if (item.kind === "directory") {
              if (depth >= 5 || queue.length >= budget) { incomplete = true; continue; }
              queue.push({ directory: directory + "/" + item.name, depth: depth + 1 });
            } else if (item.kind === "file" && /\.md$/i.test(item.name) && !/^readme\.md$/i.test(item.name)) {
              if (locations.length >= 128) { incomplete = true; break; }
              locations.push({ location: { directory, file: item.name, scope, source }, page });
            }
          }
        } catch (error) {
          signal.throwIfAborted();
          if (depth || !(error instanceof Error && "code" in error && error.code === 5)) incomplete = true;
        }
      }
    }
  }
  const entries = new Map<string, SkillEntry>();
  for (let i = 0; i < locations.length; i += 4) {
    signal.throwIfAborted();
    const batch = await Promise.all(locations.slice(i, i + 4).map(async ({ location, page }) => {
      try { return (await readSkill(readers, location, signal, page))?.entry; }
      catch { return undefined; }
    }));
    for (const entry of batch) {
      if (!entry) { incomplete = true; continue; }
      const winner = entries.get(entry.name);
      if (winner) winner.shadowed = (winner.shadowed ?? 0) + 1;
      else entries.set(entry.name, entry);
    }
  }
  signal.throwIfAborted();
  return { entries, incomplete };
}
