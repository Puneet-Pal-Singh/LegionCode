import {
  ArrowUp,
  ChevronDown,
  Cloud,
  Folder,
  GitBranch,
  LaptopMinimal,
  LockKeyhole,
  Paperclip,
  ShieldCheck,
  ShieldOff,
  X,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { FaApple } from "react-icons/fa6";
import { desktopInstaller, desktopRelease } from "@/lib/desktop-release";
import ModelPicker from "./model-picker";
import { localMachine, tasks, type DemoTask } from "./mock-tasks";

const permissions = {
  "Ask for approval": LockKeyhole,
  "Approve for me": ShieldCheck,
  "Full access": ShieldOff,
};
const projects = [...new Set(tasks.map((task) => task.project))];

function Picker({
  label,
  value,
  choices,
  onChange,
  children,
}: {
  label: string;
  value: string;
  choices: string[];
  onChange: (value: string) => void;
  children?: ReactNode;
}) {
  return (
    <span className="relative inline-flex min-w-0 items-center gap-1 rounded-md hover:text-white focus-within:ring-1 focus-within:ring-white/60">
      {children ?? <span className="truncate">{value}</span>}
      <ChevronDown size={13} className="shrink-0" />
      <select
        aria-label={label}
        className="absolute inset-0 size-full cursor-pointer opacity-0"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {choice}
          </option>
        ))}
      </select>
    </span>
  );
}

export default function DemoComposer({
  task,
  select,
}: {
  task?: DemoTask;
  select: (index: number) => void;
}) {
  const [input, setInput] = useState("");
  const [mode, setMode] = useState(
    task?.initialStatus === "Needs approval"
      ? "Ask for approval"
      : "Approve for me",
  );
  const [placement, place] = useState(task?.location ?? localMachine);
  const [project, setProject] = useState(task?.project ?? projects[0]);
  const [branch, setBranch] = useState(task?.branch ?? "main");
  const [attachment, attach] = useState("");
  const [showFiles, setShowFiles] = useState(false);
  const [showDownload, setShowDownload] = useState(false);
  const candidates = tasks.filter(
    (item) => !project || item.project === project,
  );
  const files = task
    ? Object.keys(task.files)
    : candidates.flatMap((item) => Object.keys(item.files));
  const Permission = permissions[mode as keyof typeof permissions];
  const Location = placement === "Cloud" ? Cloud : LaptopMinimal;
  function chooseProject(next: string) {
    setProject(next);
    setBranch("main");
    attach("");
    setShowDownload(false);
  }
  return (
    <div
      className={
        task
          ? "mx-auto w-full max-w-[848px] shrink-0 px-3 pb-3 sm:px-6"
          : "mx-auto w-full max-w-[704px]"
      }
    >
      {!task && (
        <>
          <h3 className="mb-4 text-center text-2xl font-normal tracking-[-0.025em] text-zinc-100 sm:text-[30px] sm:leading-tight [&_svg]:size-[22px]">
            What should we build
            {project ? (
              <>
                {" "}
                in{" "}
                <Picker
                  label="Change project"
                  choices={projects}
                  value={project}
                  onChange={chooseProject}
                >
                  <span>{project}?</span>
                </Picker>
              </>
            ) : (
              "?"
            )}
          </h3>
          {project && (
            <div className="-mt-2 mb-4 text-center text-sm text-zinc-400">
              or{" "}
              <button
                onClick={() => chooseProject("")}
                className="hover:text-white"
              >
                start without a project
              </button>
            </div>
          )}
        </>
      )}
      {showDownload && (
        <div className="mb-3 rounded-xl border border-white/15 bg-[#101113] p-4 text-left">
          <div className="flex items-start justify-between gap-3">
            <div role="status">
              <p className="text-sm font-medium text-white">
                Delegate this task to LegionCode
              </p>
              <p className="mt-1 text-[13px] leading-5 text-zinc-400">
                This demo keeps your draft here. Download the app to run it on
                your own project.
              </p>
            </div>
            <button
              aria-label="Dismiss download banner"
              className="-m-1.5 rounded-md p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
              onClick={() => setShowDownload(false)}
            >
              <X size={16} />
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px]">
            <a
              href={desktopInstaller}
              download={desktopRelease.file}
              className="inline-flex min-h-9 items-center gap-2 rounded-full bg-white px-4 font-medium text-black hover:bg-zinc-200"
            >
              <FaApple aria-hidden size={15} /> Download LegionCode
            </a>
            <a
              href="/download/"
              target="_blank"
              rel="noopener"
              className="text-zinc-300 hover:underline"
            >
              Mac install guide ↗
            </a>
          </div>
        </div>
      )}
      <form
        onBlur={(event) => {
          if (!event.relatedTarget?.closest("[data-file-picker]"))
            setShowFiles(false);
        }}
        className="@container relative rounded-2xl border border-white/15 bg-[#0e0e0f] px-3 py-3 focus-within:border-white/35 sm:px-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!input.trim()) return;
          setShowFiles(false);
          setShowDownload(true);
        }}
      >
        {attachment && (
          <button
            type="button"
            onClick={() => attach("")}
            aria-label={"Remove " + attachment}
            className="mb-2 flex items-center gap-2 rounded-md bg-white/10 px-2 py-1 text-xs"
          >
            {attachment}
            <X size={12} />
          </button>
        )}
        <textarea
          aria-label={task ? "Demo follow-up" : "Demo prompt"}
          onFocus={() => setShowFiles(false)}
          value={input}
          rows={task ? 2 : 3}
          onChange={(event) => {
            setInput(event.target.value);
            setShowFiles(event.target.value.endsWith("@"));
            setShowDownload(false);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") setShowFiles(false);
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
          placeholder="Ask LegionCode anything, @ for files, $ for skills, / for commands"
          className="block w-full resize-none @max-[260px]:min-h-[60px] bg-transparent text-sm text-white placeholder:text-zinc-500 focus:outline-none"
        />
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-[13px] text-zinc-300 @max-[290px]:gap-1 @max-[290px]:text-xs">
          <div className="flex items-center gap-3 @max-[290px]:gap-2 @max-[290px]:[&_.lucide-chevron-down]:hidden">
            <div data-file-picker className="flex items-center">
              <button
                type="button"
                aria-label="Attach project file"
                aria-expanded={showFiles}
                className="py-1 hover:text-white"
                onClick={() => setShowFiles(!showFiles)}
              >
                <Paperclip size={16} />
              </button>
              {showFiles && (
                <div
                  className="absolute bottom-14 left-2 z-10 max-h-36 max-w-full overflow-y-auto rounded-xl border border-white/15 bg-zinc-900 p-1 shadow-xl"
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setShowFiles(false);
                  }}
                >
                  {files.map((file) => (
                    <button
                      type="button"
                      key={file}
                      className="block w-full rounded-lg px-3 py-2 text-left hover:bg-white/10"
                      onClick={() => {
                        attach(file);
                        setInput(input.replace(/@$/, ""));
                        setShowFiles(false);
                      }}
                    >
                      {file}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <Picker
              label="Permission mode"
              choices={Object.keys(permissions)}
              value={mode}
              onChange={setMode}
            >
              <Permission size={15} />
              <span className="@max-[420px]:hidden">{mode}</span>
            </Picker>
          </div>
          <div className="ml-auto flex min-w-0 items-center justify-end gap-2 @max-[290px]:gap-1 @min-[490px]:gap-3">
            <ModelPicker agent={task?.agent} />
            {task && (
              <svg
                className="hidden size-4 shrink-0 @min-[370px]:block"
                viewBox="0 0 20 20"
                role="img"
                aria-label="32% of context used"
              >
                <circle
                  cx="10"
                  cy="10"
                  r="8"
                  stroke="#404044"
                  strokeWidth="2"
                  fill="none"
                />
                <circle
                  cx="10"
                  cy="10"
                  r="8"
                  stroke="currentColor"
                  strokeWidth="2"
                  fill="none"
                  strokeDasharray="16 51"
                  transform="rotate(-90 10 10)"
                />
              </svg>
            )}
            <button
              type="submit"
              disabled={!input.trim()}
              className="grid size-8 shrink-0 place-items-center rounded-full @max-[290px]:size-7 bg-white text-black disabled:bg-zinc-800 disabled:text-zinc-500"
              aria-label="Send demo message"
            >
              <ArrowUp size={16} />
            </button>
          </div>
        </div>
      </form>
      <div className="mt-[5px] flex flex-wrap items-center gap-x-4 gap-y-2 px-1 py-1.5 text-[13px] text-zinc-400">
        <span className="inline-flex items-center gap-1.5">
          <Location size={15} />
          {task ? (
            placement
          ) : (
            <Picker
              label="Run in"
              choices={[localMachine, "Cloud"]}
              value={placement}
              onChange={(next) => place(next === "Cloud" ? next : localMachine)}
            />
          )}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Folder size={15} />
          {task ? (
            project
          ) : (
            <Picker
              label="Project"
              choices={project ? projects : ["Choose project", ...projects]}
              value={project || "Choose project"}
              onChange={chooseProject}
            />
          )}
        </span>
        {project && (
          <span className="ml-auto inline-flex items-center gap-1.5">
            <GitBranch size={14} />
            {task ? (
              <Picker
                label="Switch branch and sample chat"
                choices={candidates.map((item) => item.branch)}
                value={branch}
                onChange={(next) =>
                  select(
                    tasks.findIndex(
                      (item) =>
                        item.project === project && item.branch === next,
                    ),
                  )
                }
              />
            ) : (
              <Picker
                label="Branch"
                choices={["main", ...candidates.map((item) => item.branch)]}
                value={branch}
                onChange={setBranch}
              />
            )}
          </span>
        )}
      </div>
    </div>
  );
}
