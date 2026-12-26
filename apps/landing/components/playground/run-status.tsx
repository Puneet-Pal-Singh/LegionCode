import {
  CircleCheck,
  CircleStop,
  LoaderCircle,
  ShieldQuestion,
} from "lucide-react";
import type { DemoTask, RunStatus } from "./mock-tasks";

export const statusStyles = {
  "Ready for review": { Icon: CircleCheck, color: "text-emerald-400" },
  "Needs approval": { Icon: ShieldQuestion, color: "text-amber-300" },
  Running: {
    Icon: LoaderCircle,
    color: "text-blue-400 motion-safe:animate-spin",
  },
  Stopped: { Icon: CircleStop, color: "text-zinc-500" },
};

export function RunStatusPanel({
  task,
  status,
  step,
  updateStatus,
}: {
  task: DemoTask;
  status: RunStatus;
  step: number;
  updateStatus: (status: RunStatus) => void;
}) {
  if (status === "Ready for review") return null;
  const { Icon, color } = statusStyles[status];
  return (
    <div
      aria-live="polite"
      className="rounded-xl border border-white/10 bg-[#0c0c0e] p-4 text-sm"
    >
      <div className="flex items-center gap-2">
        <Icon size={16} className={color} />
        {status === "Running"
          ? "Running checks"
          : status === "Stopped"
            ? "Command declined"
            : "Allow this command?"}
      </div>
      <code className="my-3 block [overflow-wrap:anywhere] text-xs text-zinc-300">
        {task.command}
      </code>
      {status === "Needs approval" ? (
        <>
          <p className="text-zinc-400">
            Claude Code wants to check the staging database for missing or
            duplicate events.
          </p>
          <div className="mt-4 flex gap-3 text-xs">
            <button
              className="rounded-full bg-white px-4 py-2 font-medium text-black"
              onClick={() => updateStatus("Running")}
            >
              Allow once
            </button>
            <button
              className="rounded-full border border-white/15 px-4 py-2 hover:bg-white/5"
              onClick={() => updateStatus("Stopped")}
            >
              Decline
            </button>
          </div>
        </>
      ) : status === "Stopped" ? (
        <button
          className="text-blue-300 hover:underline"
          onClick={() => updateStatus("Needs approval")}
        >
          Review command again
        </button>
      ) : (
        <p className="text-zinc-400">{task.output[step]}</p>
      )}
    </div>
  );
}
