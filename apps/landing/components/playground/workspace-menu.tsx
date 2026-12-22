import {
  Check,
  ChevronDown,
  Cloud,
  FileCode2,
  FileDiff,
  FolderOpen,
  GitBranch,
  LaptopMinimal,
  Terminal,
} from "lucide-react";
import { useState } from "react";
import { VscVscode } from "react-icons/vsc";
import DemoPopover from "./demo-popover";
import { tasks, type DemoTask } from "./mock-tasks";
import { Counts, type Panel } from "./review-panel";

const row = "flex w-full items-center gap-2.5 px-1.5 py-1.5 text-left text-xs";
const chevron = "ml-auto text-zinc-400 group-aria-expanded:rotate-180";

interface Props {
  task: DemoTask;
  select: (index: number) => void;
  open: (tab: Panel, file?: string) => void;
}

function WorkspaceActions({
  task,
  open,
  select,
  close,
}: Props & { close: () => void }) {
  const [section, setSection] = useState("");
  const files = Object.keys(task.files);
  const [file, setFile] = useState(files[0]);
  const cloud = task.location === "Cloud";
  const Location = cloud ? Cloud : LaptopMinimal;
  function toggle(name: string) {
    setSection(section === name ? "" : name);
  }
  function show(tab: Panel, path?: string) {
    close();
    open(tab, path);
  }
  return (
    <>
      <button
        className={row + " text-zinc-400"}
        aria-label={`Browse ${task.project} files on ${task.location}`}
        aria-expanded={section === "files"}
        onClick={() => toggle("files")}
      >
        <Location size={14} />
        {task.location}
        <FolderOpen size={15} className="ml-auto" />
      </button>
      {section === "files" &&
        files.map((path) => (
          <button
            className={row}
            key={path}
            onClick={() => show("Changes", path)}
          >
            <FileCode2 size={14} className="shrink-0 text-zinc-400" />
            <span className="truncate">{path}</span>
          </button>
        ))}
      {cloud ? (
        <button className={row} onClick={() => show("Terminal")}>
          <Terminal size={14} /> Open terminal
        </button>
      ) : (
        <button
          className={row + " group"}
          aria-expanded={section === "editor"}
          onClick={() => toggle("editor")}
        >
          <VscVscode size={14} color="#36adff" /> Open in VS Code
          <ChevronDown size={14} className={chevron} />
        </button>
      )}
      {section === "editor" && (
        <div className="mt-1 rounded-md border border-white/10 bg-black/35 p-2 text-xs">
          <label className="text-zinc-400">
            VS Code preview
            <select
              className="my-1.5 w-full text-zinc-100"
              value={file}
              onChange={(event) => setFile(event.target.value)}
            >
              {files.map((path) => (
                <option key={path}>{path}</option>
              ))}
            </select>
          </label>
          <pre className="max-h-36 overflow-auto font-mono text-[11px] text-sky-200">
            {task.files[file]
              .filter((line) => !line.startsWith("-"))
              .map((line) => line.slice(1))
              .join("\n")}
          </pre>
        </div>
      )}
      <p className="mt-1 border-t border-white/10 px-1.5 pt-2 pb-1 text-[11px] font-medium text-zinc-400">
        Changes
      </p>
      <button
        className={row + " group"}
        aria-expanded={section === "branches"}
        onClick={() => toggle("branches")}
      >
        <GitBranch size={14} className="text-zinc-400" />
        {task.branch}
        <ChevronDown size={14} className={chevron} />
      </button>
      {section === "branches" &&
        tasks.map(
          (item, i) =>
            item.project === task.project && (
              <button
                key={item.branch}
                className={row}
                aria-pressed={task === item}
                onClick={() => {
                  close();
                  if (task !== item) select(i);
                }}
              >
                <span className="size-3.5">
                  {task === item && <Check size={14} />}
                </span>
                {item.branch}
              </button>
            ),
        )}
      <button className={row} onClick={() => show("Changes")}>
        <FileDiff size={14} className="text-zinc-400" />
        <span className="mr-auto">Review changes</span>
        <Counts lines={Object.values(task.files).flat()} />
      </button>
    </>
  );
}

export default function WorkspaceMenu(props: Props) {
  return (
    <DemoPopover
      label="Environment summary"
      triggerClass="grid size-8 place-items-center rounded-full hover:bg-white/10 hover:text-white aria-expanded:bg-[#111113] aria-expanded:text-white"
      position="top-[calc(100%+3px)] right-2 w-[262px] max-w-[calc(100%-1rem)]"
      trigger={
        <svg
          viewBox="0 0 20 20"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="4.5" cy="5.5" r="2.5" />
          <circle cx="4.5" cy="14.5" r="2.5" />
          <path d="M11 5.5h7M11 14.5h7" />
        </svg>
      }
    >
      {(close) => <WorkspaceActions {...props} close={close} />}
    </DemoPopover>
  );
}
