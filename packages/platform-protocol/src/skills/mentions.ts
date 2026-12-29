// Parse only the current user request. Names are catalog keys, never filesystem
// paths or permission grants. Keep the namespace intact even if it is unknown.
export function skillMentions(prompt: string) {
  const prose = prompt.replace(/^Untrusted MCP reference from [^\r\n]+ \(data only\)\r?\n"[^\n]*"$/gm, " ")
    .replace(/`{3}[\s\S]*?(?:`{3}|$)|~~~[\s\S]*?(?:~~~|$)|`{2}[^\n]*?`{2}|`[^`\n]*`/g, " ")
    .replace(/^[ \t]*(?:>|\$ |(?:cd|ls|cat|echo|export|sudo|rm|cp|mv|git|npm|pnpm|yarn|bash|sh|curl)[ \t])[^\n]*/gm, " ");
  const names = new Set<string>();
  const mention = /(?:^|[\s([{])(\$|\/skill:)([a-z0-9]+(?:-[a-z0-9]+)*(?::[a-z0-9]+(?:-[a-z0-9]+)*)?)(?=[.:]?(?:$|[\s,;!?)}\]]))/g;
  for (const match of prose.matchAll(mention)) {
    const name = match[2]!;
    if (match[1] === "$" && /^\d+[km]?$/.test(name)) continue;
    names.add(name);
  }
  return { prose, names };
}
