import {
  ArrowUp,
  ChevronRight,
  Cloud,
  FileCode2,
  Folder,
  GitBranch,
  Laptop,
  Terminal,
  ShieldCheck,
  PanelLeft,
  PanelRight,
  ChevronDown,
} from "lucide-react";
import { useState, useEffect, useRef } from "react";
import type { DemoTask } from "./mock-tasks";
import { Counts, type Panel } from "./review-panel";

interface Props {
  task: DemoTask;
  open: (tab: Panel, file?: string) => void;
  toggleLeft: () => void;
  toggleRight: () => void;
}

export default function AgentChatPanel({
  task,
  open,
  toggleLeft,
  toggleRight,
}: Props) {
  const [input, setInput] = useState("");
  const [question, setQuestion] = useState("");
  const [model, setModel] = useState("GPT-5");
  const history = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (question && history.current)
      history.current.scrollTop = history.current.scrollHeight;
  }, [question]);
  const files = Object.entries(task.files);
  return (
    <div className="flex h-full min-w-0 flex-col bg-black">
      <div className="flex h-11 shrink-0 items-center gap-3 border-b border-white/10 px-4 text-zinc-400">
        <button
          onClick={toggleLeft}
          aria-label="Toggle projects"
          className="hidden hover:text-white lg:block"
        >
          <PanelLeft size={16} />
        </button>
        <span className="truncate font-medium text-zinc-100">{task.title}</span>
        <button
          onClick={toggleRight}
          aria-label="Toggle workspace tools"
          className="ml-auto hidden hover:text-white lg:block"
        >
          <PanelRight size={16} />
        </button>
      </div>
      <div
        ref={history}
        className="flex-1 space-y-5 overflow-y-auto px-5 py-5 text-[14px] leading-[1.55] sm:px-6"
      >
        <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-md bg-[#202022] px-4 py-2.5 text-zinc-100">
          {task.prompt}
        </p>
        <p>{task.discovery}</p>
        <details className="group text-[13px] text-zinc-400">
          <summary className="flex cursor-pointer items-center gap-1 hover:text-white">
            Worked for {task.time}{" "}
            <ChevronRight className="group-open:rotate-90" size={14} />
          </summary>
          <div className="mt-3 ml-1 space-y-2 border-l border-white/10 pl-4">
            {files.map(([file]) => (
              <button
                key={file}
                onClick={() => open("Changes", file)}
                className="block text-left hover:text-white"
              >
                Edited {file}
              </button>
            ))}
            <button
              onClick={() => open("Terminal")}
              className="flex items-center gap-2 hover:text-white"
            >
              <Terminal size={14} />
              {task.command}
            </button>
          </div>
        </details>
        <p>{task.summary}</p>
        <div className="overflow-hidden rounded-xl border border-white/10 text-[13px]">
          <button
            onClick={() => open("Changes")}
            className="flex w-full items-center gap-2 bg-white/[0.04] px-3 py-2.5 hover:bg-white/10"
          >
            {files.length} {files.length === 1 ? "file" : "files"} changed{" "}
            <Counts lines={Object.values(task.files).flat()} />
            <span className="ml-auto">Review</span>
            <ChevronRight size={14} />
          </button>
          {files.map(([file, lines]) => (
            <button
              key={file}
              onClick={() => open("Changes", file)}
              className="flex w-full items-center gap-2 border-t border-white/5 px-3 py-2 text-zinc-400 hover:bg-white/5"
            >
              <FileCode2 size={14} />
              <span className="mr-auto truncate">{file}</span>
              <Counts lines={lines} />
            </button>
          ))}
        </div>
        {question && (
          <div aria-live="polite">
            <p className="break-words rounded-xl bg-white/10 p-3">{question}</p>
            <p className="mt-3">
              This is an interactive preview.{" "}
              <a className="underline" href="/cloud/">
                Request Cloud access
              </a>{" "}
              to run a task on your own repository.
            </p>
          </div>
        )}
      </div>
      <form
        className="mx-3 mb-3 sm:mx-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (input.trim()) {
            setQuestion(input);
            setInput("");
          }
        }}
      >
        <div className="rounded-2xl border border-white/15 bg-[#0e0e0f] p-3 focus-within:border-white/40">
          <input
            aria-label="Demo follow-up"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask LegionCode anything, @ for files, $ for skills"
            className="w-full bg-transparent pb-5 text-sm placeholder:text-zinc-500 focus:outline-none"
          />
          <div className="flex items-center gap-3 text-xs text-zinc-300">
            <label className="relative flex items-center gap-1">
              {model}
              <ChevronDown size={13} />
              <select
                aria-label="Demo model"
                className="absolute inset-0 w-full cursor-pointer opacity-0"
                value={model}
                onChange={(e) => setModel(e.target.value)}
              >
                {["GPT-5", "Claude Sonnet", "Gemini Flash", "Kimi K2"].map(
                  (m) => (
                    <option key={m}>{m}</option>
                  ),
                )}
              </select>
            </label>
            <a
              href="/docs/permissions/"
              className="flex items-center gap-1 hover:text-white"
            >
              <ShieldCheck size={14} />
              Supervised
            </a>
            <button
              disabled={!input.trim()}
              className="ml-auto rounded-full bg-white p-1.5 text-black disabled:bg-zinc-600"
              aria-label="Send demo message"
            >
              <ArrowUp size={15} />
            </button>
          </div>
        </div>
        <div className="mt-2.5 flex items-center gap-2 px-1 text-xs text-zinc-400">
          {task.location === "Cloud" ? (
            <Cloud size={14} />
          ) : (
            <Laptop size={14} />
          )}
          {task.location}
          <Folder size={14} />
          {task.project}
          <GitBranch size={13} className="ml-auto" />
          {task.branch}
        </div>
      </form>
    </div>
  );
}
