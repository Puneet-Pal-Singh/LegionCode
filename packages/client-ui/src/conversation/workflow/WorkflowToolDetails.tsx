import type { WorkflowItem } from "@legioncode/sdk";
import { Check, Copy } from "lucide-react";
import { useContext, useMemo, useState } from "react";
import { editCounts, editPreview, WorkflowEdits } from "./workflowEdits.js";
import { DiffCodeText } from "../../review/DiffCodeText.js";
import { resolveDiffLanguage } from "../../review/resolveDiffLanguage.js";
import { SyntaxHighlighter, vscDarkPlus } from "../../syntaxHighlighting.js";

export function fileName(path: string) {
  return path.split(/[\\/]/u).at(-1) || path;
}

type EditProps = { operations: readonly WorkflowItem[] };

export function EditCounts({ operations }: EditProps) {
  const edit = useContext(WorkflowEdits)?.get(operations[0]!.itemId);
  const item = editCounts(edit, operations);
  if (item?.additions == null || item.deletions == null) return null;
  return (
    <span className="ml-2 inline-flex shrink-0 gap-1.5 text-[length:var(--lc-text-meta)] tabular-nums">
      <span className="text-emerald-400">+{item.additions}</span>
      <span className="text-red-400">-{item.deletions}</span>
    </span>
  );
}

export function InlineEditPreview({ operations }: EditProps) {
  const [copyStatus, setCopyStatus] = useState<"ready" | "copied" | "failed">("ready");
  const path = operations[0]!.filePath;
  const edit = useContext(WorkflowEdits)?.get(operations[0]!.itemId);
  const { text: preview, excerpt, partial, message } = useMemo(() => editPreview(edit, operations), [edit, operations]);
  const language = preview && preview.length > 32_000 ? "text" : resolveDiffLanguage(path ?? undefined);
  async function copy() {
    if (!preview) return;
    try {
      await navigator.clipboard.writeText(preview);
      setCopyStatus("copied");
    } catch {
      setCopyStatus("failed");
    }
  }
  return (
    <div className="my-2 min-w-0 overflow-hidden rounded-xl border border-zinc-800 bg-[#101010]">
      <div className="flex items-center border-b border-zinc-800 bg-white/5 px-3 py-1.5 text-[length:var(--lc-text-meta)] text-zinc-300">
        <span title={path ?? undefined} className="truncate">{path ? fileName(path) : "File changes"}</span>
        <EditCounts operations={operations} />
        {preview && excerpt && <span className="ml-2 text-zinc-400">{partial ? "Partial preview" : "Excerpt"}</span>}
        {preview && <button type="button" className="ml-auto flex shrink-0 items-center gap-1 rounded p-1 text-zinc-400 hover:text-white"
          aria-label="Copy change preview" title="Copy change preview" onClick={copy}>
          <span aria-live="polite">{copyStatus === "failed" ? "Copy failed" : copyStatus === "copied" ? "Copied" : ""}</span>
          {copyStatus === "copied" ? <Check size={14} /> : <Copy size={14} />}
        </button>}
      </div>
      {preview ? (
        <div className="max-h-72 overflow-auto font-mono text-[length:var(--lc-text-meta)] leading-5">
          {preview.split("\n").map((line, index) => {
            if (line.startsWith("@@") || line === "…") {
              return <div key={index} className="w-max min-w-full bg-zinc-900 px-2 text-zinc-500">{line}</div>;
            }
            const color = line.startsWith("+") ? "border-emerald-500 bg-emerald-500/15"
              : line.startsWith("-") ? "border-red-500 bg-red-500/15" : "border-transparent";
            return <div key={index} className={`flex w-max min-w-full border-l-2 px-2 text-zinc-300 ${color}`}>
              <span className="mr-3 select-none whitespace-pre text-zinc-500">{line.slice(0, 1)}</span>
              <DiffCodeText content={line.slice(1)} language={language} />
            </div>;
          })}
        </div>
      ) : (
        <div className="px-3 py-2 text-zinc-400">{message}</div>
      )}
    </div>
  );
}

export function ToolResult({ content, failed, inspector = false }: {
  content: string; failed?: boolean; inspector?: boolean;
}) {
  let json: string | undefined = inspector ? content : undefined;
  if (!inspector && /^\s*[[{]/u.test(content) && (content.match(/[[{]/gu)?.length ?? 0) <= 256) {
    try {
      const formatted = JSON.stringify(JSON.parse(content), null, 2);
      if (formatted.length <= 32_000) json = formatted;
    } catch {
      // A capped result can end mid-value. Preserve it verbatim.
    }
  }
  return (
    <div className={`my-2 flex min-h-0 flex-col overflow-hidden rounded-xl border text-[length:var(--lc-text-meta)] ${failed
      ? "border-red-500/60 bg-red-950/30 text-red-200" : "border-zinc-800 text-zinc-300"}`}>
      <div className="px-3 py-2 text-zinc-400">{json ? "json" : "plaintext"}</div>
      <div className={`overflow-auto px-3 pb-2 ${inspector ? "" : "max-h-64"}`}>
        {json ? <SyntaxHighlighter language="json" style={vscDarkPlus}
          customStyle={{ margin: 0, padding: 0, background: "transparent" }}>{json}</SyntaxHighlighter>
          : <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">{content}</pre>}
      </div>
    </div>
  );
}
