import type { TurnDiffPayload } from "@repo/platform-protocol";
import type { GitHubAPIClient } from "@legioncode/github-bridge";

function unsupported(): never { throw new Error("Unsupported workspace text diff"); }

// Only ordinary text edits. Never accept a fuzzy match, a binary patch, a
// symlink, an executable mode change or an extra path outside the review.
export async function reviewedWorkspaceFiles(client: GitHubAPIClient, owner: string, repo: string,
  base: string, diff: TurnDiffPayload) {
  if (!diff.files.length || diff.files.length > 10 || diff.patch.length > 500_000) unsupported();
  const sections = diff.patch.split(/^diff --git /mu);
  if (sections.shift() !== "" || sections.length !== diff.files.length) unsupported();
  const files: { path: string; content: string }[] = [];
  let size = 0;
  for (const file of diff.files) {
    const { path } = file;
    if (file.status !== "modified" || file.previousPath || files.some(entry => entry.path === path) ||
        !path.split("/").every(part => /^[a-zA-Z0-9_@-][a-zA-Z0-9_@.-]*$/u.test(part))) unsupported();
    const lines = sections.shift()!.split("\n");
    if (lines.at(-1) === "") lines.pop();
    if (lines.shift() !== "a/" + path + " b/" + path ||
        !/^index [0-9a-f]+\.\.[0-9a-f]+ 100644$/u.test(lines.shift() ?? "") ||
        lines.shift() !== "--- a/" + path || lines.shift() !== "+++ b/" + path) unsupported();
    const source = await client.getFileContent(owner, repo, path, base);
    size += source.length;
    if (size > 2_000_000 || !source.endsWith("\n") || source.includes("\0")) unsupported();
    files.push({ path, content: applyHunks(source.split("\n"), lines) });
  }
  return files;
}

function applyHunks(original: string[], lines: string[]) {
  const output: string[] = [];
  let cursor = 0;
  let index = 0;
  if (!lines.length) unsupported();
  while (index < lines.length) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(lines[index++]!);
    if (!match) unsupported();
    const start = Number(match[1]) - 1;
    if (start < cursor || start >= original.length) unsupported();
    while (cursor < start) output.push(original[cursor++]!);
    const next = output.length;
    if (Number(match[3]) !== next + 1) unsupported();
    while (index < lines.length && !lines[index]!.startsWith("@@ ")) {
      const line = lines[index++]!;
      if (!/^[ +\-]/u.test(line)) unsupported();
      const value = line.slice(1);
      if (line[0] !== "+" && value !== original[cursor++]) unsupported();
      if (line[0] !== "-") output.push(value);
    }
    if (cursor - start !== Number(match[2] ?? 1) || output.length - next !== Number(match[4] ?? 1)) unsupported();
  }
  return output.concat(original.slice(cursor)).join("\n");
}
