import { SkillName } from "./contract.js";

const reserved = new Set([
  "skills", "mcp", "plan", "build", "model", "side", "btw", "clear", "compact", "goal",
  "prompts", "webmcp", "feedback", "usage-limits",
]);

export function commandName(value: string) {
  const name = SkillName.parse(value);
  if (reserved.has(name) || name.length > 63) throw new Error("Unavailable command name");
  return "/" + name;
}

// Plain text only. Substitute once, without evaluating shell expressions,
// recursively interpreting arguments or expanding unbounded repeated tokens.
export function expandCommand(template: string, args: string, limit: number) {
  const values = Array.from(args.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g), m => m[1] ?? m[2] ?? m[3]);
  let result = "";
  let offset = 0;
  for (const token of template.matchAll(/\$(?:ARGUMENTS\b|[1-9]\d?\b)/g)) {
    const value = token[0] === "$ARGUMENTS" ? args : values[Number(token[0].slice(1)) - 1] ?? "";
    result += template.slice(offset, token.index) + value;
    if (result.length > limit) return result;
    offset = token.index! + token[0].length;
  }
  return result + template.slice(offset);
}
