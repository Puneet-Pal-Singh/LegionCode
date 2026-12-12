import type { LocalWorkspaceFileReader } from "../local-workspace-files.js";

// Only data files explicitly linked by the selected skill. No arbitrary paths,
// transitive includes, executable files, URLs or model-supplied filenames.
export async function withReferences(
  reader: LocalWorkspaceFileReader, directory: string, body: string, signal: AbortSignal,
) {
  const links = new Set<string>();
  const link = /(?:\]\(|^|[\s`@])(?:\.\/)?((?:references|assets|resources)\/(?:[\w-]+\/){0,3}[\w-][\w.-]{0,95}\.(?:md|txt|csv|json|ya?ml))(?=[\s)`#,!;]|\.$|$)/gm;
  for (const match of body.matchAll(link)) {
    links.add(match[1]!);
    if (links.size === 3) break;
  }
  const parts = [body];
  let remaining = 8192;
  for (const relative of links) {
    signal.throwIfAborted();
    const path = directory + "/" + relative;
    const slash = path.lastIndexOf("/");
    try {
      const page = await reader.listDirectory({ path: path.slice(0, slash), signal });
      const entry = page.entries.find(item => item.name === path.slice(slash + 1));
      if (entry?.kind !== "file" || entry.bytes > remaining || entry.unavailableReason) continue;
      const file = await reader.readBytes({ path, signal });
      if (file.path !== path || file.content.length > remaining || file.content.includes(0)) continue;
      const text = new TextDecoder("utf-8", { fatal: true }).decode(file.content);
      parts.push("Supporting data (" + relative + "):\n" + text);
      remaining -= file.content.length;
    } catch {
      signal.throwIfAborted();
    }
  }
  return parts.join("\n\n");
}
