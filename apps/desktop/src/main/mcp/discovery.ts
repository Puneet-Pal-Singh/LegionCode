import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { importMcp, ImportProblem } from "../../shared/importMcp";
import { agentDiscovery, type Candidate, type AgentDiscovery } from "../../shared/mcpDiscovery";
import type { Draft } from "../../shared/mcp";

const sources = [
  ["Codex", ".codex/config.toml"],
  ["Claude Code", ".claude.json"],
  ["Claude Desktop", "Library/Application Support/Claude/claude_desktop_config.json"],
  ["Cursor", ".cursor/mcp.json"],
  ["OpenCode", ".config/opencode/opencode.json"],
  ["OpenCode", ".config/opencode/opencode.jsonc"],
  ["T3 Code", ".t3/userdata/settings.json"],
  ["Kiro", ".kiro/settings/mcp.json"],
  ["Windsurf", ".codeium/windsurf/mcp_config.json"],
  ["Gemini CLI", ".gemini/settings.json"],
] as const;

async function readConfig(relative: string) {
  const file = await open(join(homedir(), relative), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 256000) throw new Error();
    const bytes = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== stat.size) throw new Error();
    return bytes.toString("utf8", 0, bytesRead);
  } finally {
    await file.close();
  }
}

// Preserve plain references. Never copy inline credentials, fallback values or arbitrary arguments.
function sanitize(entry: Draft): Omit<Candidate, "sources"> | undefined {
  const config = entry.config;
  let needsInput = false;
  function reference(value: string) {
    if (/^(?:Bearer )?(?:\$\{(?:env:)?[A-Za-z_]\w*\}|\{env:[A-Za-z_]\w*\})$/.test(value)) return value;
    needsInput = true;
    return "";
  }
  function fields(values: Record<string, string>) {
    return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, reference(value)]));
  }
  if (config.type === "http") {
    const url = new URL(config.url);
    if (url.username || url.password || url.search || url.hash || !/^\/(?:v\d+\/)?(?:mcp|sse)?\/?$/.test(url.pathname)) return;
    config.headers = fields(config.headers);
  } else {
    if (config.cwd?.includes(":-")) return;
    if (!/^[\w./ +@-]+$/.test(config.command) || config.command.includes(":-")) return;
    config.env = fields(config.env);
    config.args = config.args.map((arg, i) => {
      const flag = /^--?[\w-]+$/.test(arg);
      const npm = ["npx", "bunx", "uvx"].includes(config.command) &&
        config.args.slice(0, i).every(previous => ["-y", "--yes"].includes(previous)) &&
        /^(?:@[\w.-]+\/)?[\w.-]+(?:@[\w.-]+)?$/.test(arg);
      return flag || npm ? arg : reference(arg);
    });
  }
  return { entry, needsInput };
}

export async function discoverAgentServers(): Promise<AgentDiscovery> {
  const candidates: Candidate[] = [];
  const notices: string[] = [];
  const seen = new Map<string, Candidate>();
  for (const [source, path] of sources) {
    try {
      const text = await readConfig(path);
      if (!/mcpServers|mcp_servers|"mcp"\s*:/.test(text)) continue;
      const { choices, overrides, skipped } = importMcp(text, []);
      if (overrides) {
        notices.push(source + " has project overrides. Review them in Import.");
        continue;
      }
      let omitted = skipped.length;
      for (const entry of choices) {
        if (candidates.length >= 128) { omitted++; continue; }
        let candidate;
        try { candidate = sanitize(entry); } catch { candidate = undefined; }
        if (!candidate) { omitted++; continue; }
        const key = JSON.stringify(candidate.entry);
        const same = seen.get(key);
        if (same && !candidate.needsInput) {
          if (!same.sources.includes(source)) same.sources.push(source);
          continue;
        }
        const row = { ...candidate, sources: [source] };
        if (!candidate.needsInput) seen.set(key, row);
        candidates.push(row);
      }
      if (omitted) notices.push(source + " · " + omitted + " unavailable for automatic setup. Review the file in Import.");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      notices.push(source + " · " + (error instanceof ImportProblem ? error.message : "Could not read server settings. Use Import to review the file."));
    }
  }
  return agentDiscovery.parse({ candidates, notices });
}
