import {
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  FileCode2,
  Globe,
  List,
  Terminal,
  FileDiff,
} from "lucide-react";
import { useState } from "react";
import type { DemoTask, RunStatus } from "./mock-tasks";
import IncidentPreview from "./incident-preview";
import TrafficPreview from "./traffic-preview";

const tabs = { Browser: Globe, Changes: FileDiff, Terminal };
export type Panel = keyof typeof tabs;

export function Counts({ lines }: { lines: string[] }) {
  return (
    <span className="inline-flex gap-1.5 font-mono text-xs">
      <span className="text-emerald-400">
        +{lines.filter((l) => l.startsWith("+")).length}
      </span>
      <span className="text-red-400">
        −{lines.filter((l) => l.startsWith("-")).length}
      </span>
    </span>
  );
}

function Source({ line }: { line: string }) {
  return (
    <div
      className={`min-w-0 flex-1 whitespace-pre-wrap break-all px-3 font-mono text-[11px] leading-6 ${line.startsWith("+") ? "bg-emerald-500/15 text-emerald-200" : line.startsWith("-") ? "bg-rose-500/15 text-rose-200" : "text-zinc-400"}`}
    >
      {line}
    </div>
  );
}

export default function ReviewPanel({
  task,
  status,
  step,
  panel,
  open,
  selected,
  collapsed,
  setCollapsed,
}: {
  task: DemoTask;
  status: RunStatus;
  step: number;
  panel: Panel;
  open: (tab: Panel) => void;
  selected: string;
  collapsed: string[];
  setCollapsed: (files: string[]) => void;
}) {
  const [split, setSplit] = useState(false);
  const files = Object.keys(task.files);
  const allCollapsed = collapsed.length === files.length;
  const toggleLabel = allCollapsed ? "Expand all diffs" : "Collapse all diffs";
  const ToggleIcon = allCollapsed ? ChevronsUpDown : ChevronsDownUp;
  return (
    <section
      aria-label="Workspace tools"
      className="flex h-full min-h-0 flex-col overflow-hidden border-white/10 bg-[#0c0c0e] lg:border-l"
    >
      <div className="flex h-12 shrink-0 items-center gap-1 border-b border-white/10 px-2">
        {(Object.keys(tabs) as Panel[]).map((tab) => {
          const Icon = tabs[tab];
          if (tab === "Browser" && !task.preview) return null;
          return (
            <button
              key={tab}
              aria-pressed={panel === tab}
              onClick={() => open(tab)}
              className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-xs text-zinc-400 hover:text-white aria-pressed:bg-white/10 aria-pressed:text-white"
            >
              <Icon size={14} />
              {tab}
            </button>
          );
        })}
      </div>
      {panel === "Browser" &&
        (task.preview === "incidents" ? (
          <IncidentPreview step={step} />
        ) : (
          <TrafficPreview />
        ))}
      {panel === "Terminal" && (
        <div className="overflow-auto p-5 font-mono text-xs leading-6">
          <p className="text-zinc-400">
            {task.project} / {task.branch}
          </p>
          {status === "Ready for review" || status === "Running" ? (
            <>
              <p>
                <span className="text-emerald-400">❯ </span>
                {task.command}
              </p>
              <pre className="my-4 whitespace-pre-wrap text-zinc-300">
                {task.output.slice(0, step + 1).join("\n")}
              </pre>
              {status === "Ready for review" && (
                <p className="text-zinc-400">Process exited with code 0</p>
              )}
            </>
          ) : (
            <p>
              {status === "Stopped"
                ? "Command declined."
                : "Waiting for approval."}
            </p>
          )}
        </div>
      )}
      {panel === "Changes" && (
        <div key={selected} className="min-h-0 overflow-auto">
          <div className="flex items-center gap-2 p-3 text-xs text-zinc-400">
            {status === "Ready for review" ? "Last turn" : "Working changes"}{" "}
            <Counts lines={Object.values(task.files).flat()} />
            <button
              className="ml-auto rounded p-1 hover:text-white aria-pressed:bg-white/10"
              aria-label="Unified diff"
              aria-pressed={!split}
              onClick={() => setSplit(false)}
            >
              <List size={16} />
            </button>
            <button
              aria-label="Split diff"
              className="rounded p-1 hover:text-white aria-pressed:bg-white/10"
              aria-pressed={split}
              onClick={() => setSplit(true)}
            >
              <Columns2 size={16} />
            </button>
            <button
              aria-label={toggleLabel}
              title={toggleLabel}
              className="rounded p-1 hover:bg-white/10 hover:text-white"
              onClick={() => setCollapsed(allCollapsed ? [] : files)}
            >
              <ToggleIcon size={16} />
            </button>
          </div>
          {Object.entries(task.files)
            .sort(([a], [b]) => Number(b === selected) - Number(a === selected))
            .map(([file, lines]) => (
              <div
                key={file}
                className="mx-2 mb-3 overflow-hidden rounded-lg border border-white/10"
              >
                <button
                  className="group flex w-full items-center gap-2 bg-white/5 p-3 text-xs hover:bg-white/10"
                  aria-expanded={!collapsed.includes(file)}
                  onClick={() =>
                    setCollapsed(
                      collapsed.includes(file)
                        ? collapsed.filter((name) => name !== file)
                        : [...collapsed, file],
                    )
                  }
                >
                  <ChevronDown
                    size={14}
                    className="shrink-0 -rotate-90 group-aria-expanded:rotate-0"
                  />
                  <FileCode2 size={14} />
                  <span className="mr-auto truncate">{file}</span>
                  <Counts lines={lines} />
                </button>
                {!collapsed.includes(file) &&
                  (split ? (
                    <div className="grid grid-cols-2 divide-x divide-white/10">
                      {["+", "-"].map((exclude) => (
                        <div key={exclude}>
                          {lines
                            .filter((line) => !line.startsWith(exclude))
                            .map((line, i) => (
                              <Source key={i} line={line} />
                            ))}
                        </div>
                      ))}
                    </div>
                  ) : (
                    lines.map((line, i) => <Source key={i} line={line} />)
                  ))}
              </div>
            ))}
        </div>
      )}
    </section>
  );
}
