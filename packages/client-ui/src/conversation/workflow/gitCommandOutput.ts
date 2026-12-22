import type { WorkflowItem } from "@legioncode/sdk";
import { DiffContentSchema } from "@repo/shared-types";
import { z } from "zod";

const statusSchema = z.object({
  gitAvailable: z.boolean(),
  branch: z.string(),
  hasStaged: z.boolean(),
  hasUnstaged: z.boolean(),
  comparisonTruncated: z.boolean().optional(),
  files: z.array(z.object({ path: z.string(), isStaged: z.boolean(), status: z.string() })),
});

function readResult(value: string | null): unknown {
  try {
    return value ? JSON.parse(value) : null;
  } catch {
    // Truncated or legacy text must never be reported as a clean checkout.
    return null;
  }
}

// Format only on expansion. Compact diffs are already patches, while saved
// service results can contain structured status and per-file diff objects.
export function gitCommandOutput(item: WorkflowItem): string | null {
  const raw = item.outputContent;
  if (!raw || !/^\s*[[{]/u.test(raw)) return raw;
  if (item.toolName !== "git_status" && item.toolName !== "git_diff") return raw;
  const result = readResult(raw);
  const unavailable = item.outputTruncated ? null : "Could not display saved Git output.";
  if (item.toolName === "git_status") {
    const parsed = statusSchema.safeParse(result);
    if (!parsed.success) return unavailable;
    const status = parsed.data;
    if (!status.gitAvailable) return "Git unavailable";
    const lines = [status.branch ? "On branch " + status.branch : "Detached HEAD"];
    for (const staged of [true, false]) {
      const files = status.files.filter(file => file.isStaged === staged);
      if (files.length || (staged ? status.hasStaged : status.hasUnstaged)) {
        lines.push(staged ? "Changes to be committed:" : "Changes outside the index:",
          ...files.map(file => "  " + file.status + ": " + file.path));
      }
    }
    if (status.comparisonTruncated || item.outputTruncated) lines.push("Partial result");
    else if (!status.hasUnstaged && !status.hasStaged && !status.files.length) lines.push("nothing to commit, working tree clean");
    return lines.join("\n");
  }
  const parsed = DiffContentSchema.safeParse(result);
  if (!parsed.success) return unavailable;
  const diff = parsed.data;
  if (diff.isBinary) return "Binary file changed";
  if (!diff.hunks.length && !diff.isNewFile && !diff.isDeleted && diff.oldPath === diff.newPath) return null;
  return [
    "--- " + (diff.isNewFile ? "/dev/null" : "a/" + diff.oldPath),
    "+++ " + (diff.isDeleted ? "/dev/null" : "b/" + diff.newPath),
    ...diff.hunks.flatMap(hunk => [
      hunk.header,
      ...hunk.lines.map(line => (line.type === "added" ? "+" : line.type === "deleted" ? "-" : " ") + line.content),
    ]),
  ].join("\n");
}
