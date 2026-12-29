import { cloudEnvironmentLimits } from "@repo/platform-protocol";
import { Pencil } from "lucide-react";
import type { CloudEnvironmentDefinition } from "@repo/platform-protocol";
import { useRef, useState, type CSSProperties } from "react";
import { SyntaxHighlighter, vscDarkPlus } from "../syntaxHighlighting.js";
import { EnvironmentDialog } from "./EnvironmentDialog.js";

const text: CSSProperties = {
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12, lineHeight: "20px",
  tabSize: 2, whiteSpace: "pre", fontVariantLigatures: "none", letterSpacing: "normal", textShadow: "none",
};

export function EnvironmentScript({ install, value, close, save }: {
  install: boolean; value: string; close: () => void; save: (value: string) => void;
}) {
  const title = install ? "Install script" : "Start skill";
  const [code, setCode] = useState(value);
  const [line, setLine] = useState(0);
  const highlighted = useRef<HTMLDivElement>(null);
  const gutter = useRef<HTMLDivElement>(null);
  const limit = install ? cloudEnvironmentLimits.installScript : cloudEnvironmentLimits.startInstructions;
  return <EnvironmentDialog title={title} width={960} close={close} save={() => save(code)}
    disabled={code.length > limit || code === value}>
    <div className="relative h-[min(52dvh,540px)] overflow-hidden rounded-lg border border-zinc-700 bg-[var(--lc-color-surface)] focus-within:border-zinc-500 focus-within:ring-1 focus-within:ring-zinc-400" style={text}>
      <div ref={gutter} aria-hidden className="absolute inset-y-0 left-0 w-11 overflow-hidden pr-3 text-right text-zinc-500">
        {code.split("\n").map((_, i) => <div key={i} className={line === i ? "text-white" : undefined}>{i + 1}</div>)}
      </div>
      <div ref={highlighted} aria-hidden className="pointer-events-none absolute inset-y-0 left-11 right-0 overflow-hidden">
        <div className="absolute inset-x-0 h-[20px] border border-white/15" style={{ top: line * 20 }} />
        <SyntaxHighlighter language={install ? "bash" : "markdown"} style={vscDarkPlus}
          customStyle={{ ...text, overflow: "visible", background: "transparent", padding: 0, margin: 0, width: "max-content", paddingRight: 30, paddingBottom: 32 }}
          codeTagProps={{ style: text }}>{code + "\n"}</SyntaxHighlighter>
      </div>
      <textarea aria-label={title} wrap="off" spellCheck={false} autoCapitalize="off" autoCorrect="off"
        className="absolute inset-y-0 left-11 right-0 resize-none border-0 bg-transparent p-0 text-transparent caret-white outline-none selection:bg-blue-400/40"
        style={text} value={code} onChange={e => setCode(e.target.value)}
        onSelect={e => setLine(code.slice(0, e.currentTarget.selectionStart).split("\n").length - 1)}
        onScroll={({ currentTarget: area }) => {
          highlighted.current?.scrollTo(area.scrollLeft, area.scrollTop);
          gutter.current?.scrollTo(0, area.scrollTop);
        }} />
    </div>
    <div className="mt-2 flex justify-between gap-3 text-xs text-zinc-400">
      <span>{install ? "Bash runs during the build with internet access. Only new files persist." : "Markdown guidance for the agent. This text is never run as a script."} Keep secrets out.</span>
      <span className={code.length > limit ? "text-rose-300" : ""}>{code.length}/{limit}</span>
    </div>
  </EnvironmentDialog>;
}

export function EnvironmentScripts({ draft, change, embedded }: {
  draft: CloudEnvironmentDefinition;
  change: (draft: CloudEnvironmentDefinition) => void;
  embedded?: boolean;
}) {
  const [script, setScript] = useState<"installScript" | "startInstructions">();
  return <>
    {script && <EnvironmentScript install={script === "installScript"} value={draft[script]} close={() => setScript(undefined)}
      save={value => { change({ ...draft, [script]: value }); setScript(undefined); }} />}
    <div className="ui-surface-section divide-y divide-white/10 px-4">
      {(["installScript", "startInstructions"] as const).map(key => {
        const title = key === "installScript" ? "Install script" : "Start skill";
        return <button key={key} type="button" aria-label={title} onClick={() => setScript(key)}
          className="flex min-h-11 w-full items-center gap-3 py-3 text-left hover:text-white">
          <span className="max-w-[65%] shrink-0">{title}
            {!embedded && key === "installScript" && <small className="block text-xs text-zinc-400">Runs on the next environment build.</small>}
          </span>
          <span className={"min-w-0 flex-1 truncate text-zinc-400 " + (draft[key] ? "font-mono" : "text-right")}>
            {draft[key] || "Not set"}
          </span>
          <Pencil size={15} className="shrink-0 text-zinc-400" />
        </button>;
      })}
    </div>
  </>;
}
