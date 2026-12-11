import { Check, ChevronRight, CircleAlert, LoaderCircle, Minus, Square } from "lucide-react";
import { SubagentMark } from "../SubagentPicker.js";
import type { Member } from "./LocalSubagentInspector.js";

export function isActive(member: Pick<Member, "executionEvidence">) {
  return member.executionEvidence === "bound" || member.executionEvidence === "started";
}

function progress(member: Member) {
  switch (member.executionEvidence) {
    case "bound": return "Starting";
    case "started": return "Working";
    case "attempt_terminal": return "Finishing";
    case "failed": return "Failed";
    case "interrupted": return "Stopped";
    case "completed":
      switch (member.resultState) {
        case "pending": return "Result ready";
        case "consuming": return "Combining findings";
        case "consumed": return "Reported back";
        case "cancelled": return "Delivery cancelled";
        default: return "Completed";
      }
  }
}

export function SubagentRow({ member, selected, canStop, stopping, onSelect, onStop }: {
  member: Member;
  selected: boolean;
  canStop: boolean;
  stopping: boolean;
  onSelect: (row: HTMLButtonElement) => void;
  onStop: () => void;
}) {
  const active = isActive(member);
  const state = member.executionEvidence;
  return (
    <li className="group relative flex min-w-0 items-center gap-1 pl-5">
      <span aria-hidden className="absolute bottom-1/2 left-0 top-0 w-4 rounded-bl-lg border-b border-l border-zinc-700" />
      <span aria-hidden className="absolute bottom-0 left-0 top-1/2 border-l border-zinc-700 group-last:hidden" />
      <button type="button" aria-expanded={selected} onClick={(event) => onSelect(event.currentTarget)}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-2 text-left text-[13px] text-zinc-200 transition-colors hover:bg-white/5 focus-visible:outline-2 aria-expanded:bg-white/5">
        <SubagentMark name={member.name} />
        <span className="min-w-0 flex-1 truncate font-medium">{member.name}</span>
        <span className="flex shrink-0 items-center gap-1.5 text-xs text-zinc-400">
          {state === "failed" ? <CircleAlert size={13} className="text-amber-300" /> :
            state === "interrupted" ? <Minus size={13} /> :
            state === "completed" ? <Check size={14} className="text-emerald-400" /> :
            <LoaderCircle size={13} className="text-sky-300 motion-safe:animate-spin" />}
          {active && stopping ? "Stopping…" : progress(member)}
        </span>
        <ChevronRight size={14} className={selected ? "rotate-90 text-zinc-300" : "text-zinc-500"} />
      </button>
      {active && canStop ? (
        <button type="button" aria-label={"Stop " + member.name} title={"Stop " + member.name}
          className="grid size-8 shrink-0 place-items-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-zinc-100 disabled:opacity-50"
          disabled={stopping} onClick={onStop}>
          <Square size={11} fill="currentColor" />
        </button>
      ) : null}
    </li>
  );
}
