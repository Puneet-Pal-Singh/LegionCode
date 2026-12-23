import type { WorkflowItem } from "@legioncode/sdk";
import { DiffContentSchema } from "@repo/shared-types";
import { z } from "zod";
import { DiffViewer } from "../../review/DiffViewer.js";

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

export function CheckoutGitResult({ item }: { item: WorkflowItem }) {
  const result = readResult(item.outputContent);
  const status = item.toolName === "git_status" ? statusSchema.safeParse(result) : null;
  const diff = item.toolName === "git_diff" ? DiffContentSchema.safeParse(result) : null;
  const fallback = item.outputTruncated ? "Git output was truncated." :
    item.outputContent && !/^\s*[[{]/u.test(item.outputContent) ? item.outputContent : "No structured result recorded.";
  return (
    <div className="my-2 max-h-80 overflow-auto rounded-xl border border-zinc-800 px-3 py-2 text-[length:var(--lc-text-meta)] text-zinc-300">
      {status?.success ? (
        status.data.gitAvailable ? <>
          <p>{status.data.branch || "Detached HEAD"} · {[
            status.data.hasStaged && "Staged changes",
            status.data.hasUnstaged && "Unstaged changes",
            status.data.comparisonTruncated && "Partial result",
          ].filter(Boolean).join(" · ") || (status.data.files.length ? "Changed files" : "Clean working tree")}</p>
          {status.data.files.map((file, index) => <div key={index} className="font-mono">
            {file.isStaged ? "Staged" : "Unstaged"} · {file.status} · {file.path}
          </div>)}
        </> : "Git unavailable"
      ) : diff?.success ? (
        diff.data.isBinary ? "Binary file changed" :
        diff.data.hunks.length || diff.data.isNewFile || diff.data.isDeleted || diff.data.oldPath !== diff.data.newPath
          ? <DiffViewer diff={diff.data} layout="stacked" showHeader={false} />
          : "No changes in this comparison."
      ) : <pre className="whitespace-pre-wrap">{fallback}</pre>}
    </div>
  );
}
