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
] as const;

const header = z.object({
  name: SkillName,
  description: z.string().trim().min(1).max(1024),
  "disable-model-invocation": z.boolean().optional(),
});
const policy = z.object({
  interface: z.object({ display_name: z.string().optional() }).nullish(),
  policy: z.object({ allow_implicit_invocation: z.boolean().optional() }).optional(),
  allow_implicit_invocation: z.boolean().optional(),
});

function yaml(text: string) {
  if (text.length > 8192) throw new Error("Skill metadata too large");
  const doc = parseDocument(text, { logLevel: "silent", prettyErrors: false });
  if (doc.errors.length || doc.warnings.length) throw new Error("Invalid skill metadata");
  return doc.toJS({ maxAliasCount: 0 }) as unknown;
}

export function redactHome(text: string) {
  return text.replaceAll(homedir(), "~").replace(/\/(?:Users|home)\/[^/\s]+/g, "~");
}

export type SkillLocation = Pick<SkillSummary, "scope" | "source"> & { directory: string };
export type SkillEntry = SkillLocation & Omit<SkillSummary, "enabled">;
export type SkillReaders = Record<"project" | "personal", LocalWorkspaceFileReader>;

export async function readSkill(readers: SkillReaders, location: SkillLocation, signal: AbortSignal) {
  const { directory, scope, source } = location;
  if (scope === "app") return;
  const reader = readers[scope];
  const read = async (path: string, limit: number) => {
    const file = await reader.readBytes({ path, signal });
    if (file.path !== path || file.content.length > limit || file.content.includes(0))
      throw new Error("Invalid skill file");
    return new TextDecoder("utf-8", { fatal: true }).decode(file.content);
  };
  const page = await reader.listDirectory({ path: directory, signal });
  const md = page.entries.find(e => e.name === "SKILL.md");
  if (page.truncated || md?.kind !== "file" || md.bytes > 65536) return;
  const content = (await read(directory + "/SKILL.md", 65536)).replaceAll("\r\n", "\n");
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(content);
  if (!match) return;
  const data = header.parse(yaml(match[1]!));
  const body = content.slice(match[0].length).trim();
  if (!body) return;
  let displayName: string | undefined;
  let implicit = !data["disable-model-invocation"];
  const agents = page.entries.find(e => e.name === "agents");
  if (agents) {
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
    directory, scope, source, implicit, name: data.name, displayName,
    description: redactHome(data.description.replace(/\s+/g, " ")),
  };
  return { entry, body };
}

// Preserve root and native page order even when reads complete out of order.
export async function discoverSkills(readers: SkillReaders, signal: AbortSignal) {
  const locations: SkillLocation[] = [];
  let incomplete = false;
  for (const scope of ["project", "personal"] as const) {
    for (const [path, source] of roots) {
      if (scope === "project" && (source === "OpenCode config" || source === "System")) continue;
      signal.throwIfAborted();
      try {
        const page = await readers[scope].listDirectory({ path, signal });
        incomplete ||= page.truncated;
        for (const item of page.entries) {
          if (item.kind !== "directory" || !/^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,127}$/.test(item.name)) continue;
          locations.push({ scope, source, directory: path + "/" + item.name });
        }
      } catch (error) {
        signal.throwIfAborted();
        // The native directory helper treats absent and symbolic roots alike.
        if (!(error instanceof Error && "code" in error && error.code === 5)) incomplete = true;
      }
    }
  }
  const entries = new Map<string, SkillEntry>();
  incomplete ||= locations.length > 128;
  for (let i = 0; i < Math.min(locations.length, 128); i += 4) {
    signal.throwIfAborted();
    const batch = await Promise.all(locations.slice(i, i + 4).map(async location => {
      try { return (await readSkill(readers, location, signal))?.entry; }
      catch { return undefined; }
    }));
    for (const entry of batch) {
      if (!entry) incomplete = true;
      else if (!entries.has(entry.name)) entries.set(entry.name, entry);
    }
  }
  signal.throwIfAborted();
  return { entries, incomplete };
}
