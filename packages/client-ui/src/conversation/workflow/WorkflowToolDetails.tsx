import { buildDiffContentFromTurnDiff, type TurnDiffPayload, type WorkflowItem } from "@legioncode/sdk";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { DiffViewer } from "../../review/DiffViewer.js";
import { DiffCodeText } from "../../review/DiffCodeText.js";
import { resolveDiffLanguage } from "../../review/resolveDiffLanguage.js";
import { SyntaxHighlighter, vscDarkPlus } from "../../syntaxHighlighting.js";

export function fileName(path: string) {
  return path.split(/[\\/]/u).at(-1) || path;
}

export function EditCounts({ item }: { item: WorkflowItem }) {
  if (item.additions == null || item.deletions == null) return null;
  return (
    <span className="ml-2 inline-flex shrink-0 gap-1.5 text-[length:var(--lc-text-meta)] tabular-nums">
      <span className="text-emerald-400">+{item.additions}</span>
      <span className="text-red-400">-{item.deletions}</span>
    </span>
  );
}

export function InlineEditPreview({ item, turnDiff }: {
  item: WorkflowItem;
  turnDiff: TurnDiffPayload | null;
}) {
  const [copyStatus, setCopyStatus] = useState<"ready" | "copied" | "failed">("ready");
  const path = item.filePath;
  const diff = turnDiff && path ? buildDiffContentFromTurnDiff(turnDiff, path) : null;
  const preview = item.diffPreview;
  const language = resolveDiffLanguage(path ?? undefined);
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
        <EditCounts item={item} />
        {!diff && preview && <span className="ml-2 text-zinc-400">{item.editExcerpt?.replaceAll ? "Replacement excerpt" : "Excerpt"}</span>}
        {preview && <button type="button" className="ml-auto flex shrink-0 items-center gap-1 rounded p-1 text-zinc-400 hover:text-white"
          aria-label="Copy change preview" title="Copy change preview" onClick={copy}>
          <span aria-live="polite">{copyStatus === "failed" ? "Copy failed" : copyStatus === "copied" ? "Copied" : ""}</span>
          {copyStatus === "copied" ? <Check size={14} /> : <Copy size={14} />}
        </button>}
      </div>
      {diff ? (
        <DiffViewer diff={diff} className="max-h-80 min-w-0" layout="stacked"
          wordWrap={false} showHeader={false} showFileSummary={false} />
      ) : preview ? (
        <div className="max-h-72 overflow-auto font-mono text-[length:var(--lc-text-meta)] leading-5">
          {preview.split("\n").map((line, index) => {
            const color = line.startsWith("+") ? "border-emerald-500 bg-emerald-500/15"
              : line.startsWith("-") ? "border-red-500 bg-red-500/15" : "border-transparent";
            return <div key={index} className={`flex w-max min-w-full border-l-2 px-2 text-zinc-300 ${color}`}>
              <span className="mr-3 select-none whitespace-pre text-zinc-500">{line.slice(0, 1)}</span>
              <DiffCodeText content={line.slice(1)} language={language} />
            </div>;
          })}
        </div>
      ) : (
        <div className="px-3 py-2 text-zinc-400">No saved change preview for this edit.</div>
      )}
    </div>
  );
}

export function ToolResult({ content }: { content: string }) {
  let json: string | undefined;
  if (/^\s*[[{]/u.test(content) && (content.match(/[[{]/gu)?.length ?? 0) <= 256) {
    try {
      const formatted = JSON.stringify(JSON.parse(content), null, 2);
      if (formatted.length <= 32_000) json = formatted;
    } catch {
      // A capped result can end mid-value. Preserve it verbatim.
    }
  }
  return (
    <div className="my-2 overflow-hidden rounded-xl border border-zinc-800 text-[length:var(--lc-text-meta)] text-zinc-300">
      <div className="px-3 py-2 text-zinc-400">{json ? "json" : "plaintext"}</div>
      <div className="max-h-64 overflow-auto px-3 pb-2">
        {json ? <SyntaxHighlighter language="json" style={vscDarkPlus}
          customStyle={{ margin: 0, padding: 0, background: "transparent" }}>{json}</SyntaxHighlighter>
          : <pre className="whitespace-pre-wrap [overflow-wrap:anywhere]">{content}</pre>}
      </div>
    </div>
  );
}
