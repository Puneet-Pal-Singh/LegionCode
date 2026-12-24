import type { WorkflowItem } from "./turn-workflow-projection.js";

const sensitive = /password|secret|token|authorization|cookie|api[-_]?key|private[-_]?key|credentials?|headers/i;
// Also suitable as a JSON replacer/reviver. Apply before recording MCP output
// and again when reading older results, including truncated text.
export function redactIntegrationValue(key: string, value: unknown): unknown {
  if (sensitive.test(key)) return "[redacted]";
  if (typeof value !== "string") return value;
  return value.replace(/\b(?:gh[pousr]_|github_pat_|sk-)[a-z\d_-]+/gi, "[redacted]")
    .replace(/\b(?:Bearer|Basic)\s+[^\s",]+/gi, "[redacted]")
    .replace(/(https?:\/\/)[^/\s]+@/gi, "$1[redacted]@")
    .replace(/((?:password|secret|token|authorization|cookie|api[-_]?key)["']?\s*[:=]\s*)[^\n]+/gi, "$1[redacted]");
}

type TextBlock = { type: "text"; text: string };
type OmittedBlock = { type: string; omitted: true };
type IntegrationOutput = {
  content: (TextBlock | OmittedBlock)[];
  structuredContent?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function blocks(value: unknown): IntegrationOutput["content"] | null {
  if (!Array.isArray(value)) return null;
  const content: IntegrationOutput["content"] = [];
  for (const block of value) {
    if (!isRecord(block) || typeof block.type !== "string") return null;
    if (block.type === "text" && typeof block.text === "string")
      content.push({ type: "text", text: block.text });
    else if (block.omitted === true) content.push({ type: block.type, omitted: true });
    else return null;
  }
  return content;
}

// Read the bounded public result only. Older MCP events stored either the
// content array or just the structured payload. Preserve both formats on replay.
export function integrationOutput(item: WorkflowItem): IntegrationOutput {
  const text = item.outputContent ?? item.outputSummary;
  if (!text) return { content: [] };
  if (!item.outputTruncated && /^\s*[[{]/u.test(text)) {
    try {
      const value: unknown = JSON.parse(text, redactIntegrationValue);
      if (item.toolName === "mcp_call" || item.toolFamily === "mcp") {
        const content = blocks(isRecord(value) ? value.content : value);
        if (content) return { content, structuredContent: isRecord(value) ? value.structuredContent : undefined };
      }
      return { content: [], structuredContent: value };
    } catch { /* Plain text and partial JSON remain readable. */ }
  }
  return { content: [{ type: "text", text: String(redactIntegrationValue("", text)) }] };
}

export function pullRequestTitle(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const title = String(redactIntegrationValue("", value)).replace(/[\s\p{Cf}]+/gu, " ").trim();
  if (!title) return undefined;
  const characters = Array.from(title);
  const previewLength = 39;
  return characters.length > previewLength ? characters.slice(0, previewLength).join("").trimEnd() + "..." : title;
}

// Read only GitHub identifiers and the display title from the recorded MCP request. Output text
// and URLs are untrusted and never determine the operation or its target.
export function githubMcpTarget(input: Record<string, unknown> | null) {
  if (!input || !isRecord(input.arguments) || typeof input.server !== "string" ||
      typeof input.tool !== "string" || !isGithubMcp(input.server, input.tool)) return {};
  const args = input.arguments;
  const repositoryKey = args.repository_full_name != null ? "repository_full_name" : "repo_full_name";
  const repository = args[repositoryKey];
  const parts = typeof repository === "string" ? repository.split("/") : [args.owner, args.repo];
  const [owner, repo] = parts;
  if (parts.length !== 2 || typeof owner !== "string" || typeof repo !== "string" ||
      ![owner, repo].every(part => /^[a-z0-9_.-]{1,100}$/i.test(part) && part !== "." && part !== "..")) return {};
  const numberKey = ["pr_number", "pull_number", "issue_number", "number"].find(key => args[key] != null);
  const number = numberKey ? args[numberKey] : undefined;
  const validNumber = typeof number === "number" && Number.isSafeInteger(number) && number > 0;
  const toolArguments: Record<string, string | number> = typeof repository === "string"
    ? { [repositoryKey]: repository } : { owner, repo };
  if (validNumber && numberKey) toolArguments[numberKey] = number;
  return {
    integrationTitle: /^(?:github\.)?create_pull_request$/u.test(input.tool) ? pullRequestTitle(args.title) : undefined,
    integrationTarget: owner + "/" + repo + (validNumber ? "#" + number : ""),
    toolArguments,
  };
}

export function isGithubMcp(server: string, tool: string): boolean {
  return /^github$/i.test(server) || (server === "codex_apps" && tool.startsWith("github."));
}
