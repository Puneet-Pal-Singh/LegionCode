import {
  ChevronRight,
  FileCode2,
  Terminal,
  PanelLeft,
  PanelRight,
} from "lucide-react";
import WorkspaceMenu from "./workspace-menu";
import DemoComposer from "./demo-composer";
import { useState, useEffect, useRef } from "react";
import { RunStatusPanel } from "./run-status";
import type { DemoTask, RunStatus } from "./mock-tasks";
import { Counts, type Panel } from "./review-panel";

interface Props {
  task: DemoTask;
  status: RunStatus;
  step: number;
  updateStatus: (next: RunStatus) => void;
  select: (index: number) => void;
  open: (tab: Panel, file?: string) => void;
  toggleLeft?: () => void;
  toggleRight: () => void;
}

export default function AgentChatPanel({
  task,
  status,
  step,
  updateStatus,
  select,
  open,
  toggleLeft,
  toggleRight,
}: Props) {
  const [question, setQuestion] = useState("");
  const history = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (question && history.current)
      history.current.scrollTop = history.current.scrollHeight;
  }, [question]);
  const files = Object.entries(task.files);
  return (
    <div className="flex h-full min-w-0 flex-col bg-black">
      <div className="relative flex h-12 shrink-0 items-center gap-3 border-b border-white/10 pr-2 pl-4 text-zinc-400">
        {toggleLeft && (
          <button
            onClick={toggleLeft}
            aria-label="Show sidebar"
            className="hidden hover:text-white lg:block"
          >
            <PanelLeft size={16} />
          </button>
        )}
        <span className="truncate font-medium text-zinc-100">{task.title}</span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          <WorkspaceMenu task={task} select={select} open={open} />
          <button
            onClick={toggleRight}
            aria-label="Toggle workspace tools"
            className="hidden size-7 place-items-center rounded-md hover:bg-white/10 hover:text-white lg:grid"
          >
            <PanelRight size={16} />
          </button>
        </div>
      </div>
      <div
        ref={history}
        className="mx-auto w-full max-w-4xl flex-1 space-y-4 overflow-y-auto px-5 py-5 text-[14px] leading-[1.55] sm:px-6 xl:text-[15px]"
      >
        <p className="ml-auto w-fit max-w-[90%] rounded-2xl rounded-br-md bg-[#202022] px-4 py-2.5 text-zinc-100">
          {task.prompt}
        </p>
        <RunStatusPanel
          task={task}
          status={status}
          step={step}
          updateStatus={updateStatus}
        />
        {status === "Ready for review" && (
          <>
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
          </>
        )}
        {question && (
          <div aria-live="polite">
            <p className="break-words rounded-xl bg-white/10 p-3">{question}</p>
            <p className="mt-3">
              Your message stays in this demo.{" "}
              <a className="underline" href="/cloud/">
                Open LegionCode Cloud
              </a>{" "}
              to run a task on your own repository.
            </p>
          </div>
        )}
      </div>
      <DemoComposer task={task} onSend={setQuestion} select={select} />
    </div>
  );
}
