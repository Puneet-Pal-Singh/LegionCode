// Parse only the current user request. Names are catalog keys, never filesystem
// paths or permission grants. Keep the namespace intact even if it is unknown.
export function skillMentions(prompt: string) {
  const prose = prompt.replace(/^Untrusted MCP reference from [^\r\n]+ \(data only\)\r?\n"[^\n]*"$/gm, " ")
    .replace(/`{3}[\s\S]*?(?:`{3}|$)|~~~[\s\S]*?(?:~~~|$)|`{2}[^\n]*?`{2}|`[^`\n]*`/g, " ")
    .replace(/^[ \t]*(?:>|\$ |(?:cd|ls|cat|echo|export|sudo|rm|cp|mv|git|npm|pnpm|yarn|bash|sh|curl)[ \t])[^\n]*/gm, " ");
  const names = new Set<string>();
  // An explicit link identifies the catalog entry. Never reinterpret its
  // display label as a second selection or accept a filesystem path.
  const text = prose.replace(/\[([^\]\[\n]{0,256})\]\(([^)\n]{0,2048})\)/g, (_, label: string, target: string) => {
    if (!label.startsWith("$")) return " ";
    const id = /^skill:\/\/([a-z0-9-]+(?::[a-z0-9-]+)?)$/.exec(target)?.[1];
    return id ? " /skill:" + id + " " : " ";
  });
  const mention = /(?:^|[\s([{])(\$|\/skill:)([a-z0-9]+(?:-[a-z0-9]+)*(?::[a-z0-9]+(?:-[a-z0-9]+)*)?)(?=[.:]?(?:$|[\s,;!?)}\]]))/g;
  for (const match of text.matchAll(mention)) {
    const name = match[2]!;
    if (match[1] === "$" && /^\d+[km]?$/.test(name)) continue;
    names.add(name);
  }
  return { prose: text, names };
}

// Index the full catalog before filtering. A disabled source still reserves
// its name so a mention cannot silently switch to another plugin.
export function invocableSkills<T>(items: readonly T[], key: (item: T) => string, enabled: (item: T) => boolean) {
  const exact = new Map<string, T>();
  const aliases = new Map<string, T | null>();
  for (const item of items) {
    const id = key(item);
    exact.set(id, item);
    const short = id.split(":")[1];
    if (short) aliases.set(short, aliases.has(short) ? null : item);
  }
  for (const [short, item] of aliases) {
    if (item && !exact.has(short)) exact.set(short, item);
  }
  for (const [name, item] of exact) if (!enabled(item)) exact.delete(name);
  return exact;
}

export const skillContextLimits = Object.freeze({ instructions: 4, characters: 24000, suggestions: 12 });
