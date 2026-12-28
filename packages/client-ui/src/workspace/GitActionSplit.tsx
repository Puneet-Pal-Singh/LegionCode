import { useId, useRef, useState } from "react";
import { ChevronDown, CloudUpload, GitCommitHorizontal, Github } from "lucide-react";
import type { CommitNextStep } from "./GitCommitDialogView.js";

const actions = [
  { id: "commit", label: "Commit", Icon: GitCommitHorizontal },
  { id: "commit-and-push", label: "Push", Icon: CloudUpload },
  { id: "commit-and-pr", label: "Create PR", Icon: Github },
] as const;

type Choice = { detail: string; run?: () => void };

export function GitActionSplit({ selected, choices, selecting, locked }: {
  selected: CommitNextStep;
  choices: Partial<Record<CommitNextStep, Choice>>;
  selecting?: boolean;
  locked?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useId();
  const { Icon, label } = actions.find(action => action.id === selected)!;
  const current = choices[selected];
  function dismiss() {
    setOpen(false);
    toggle.current?.focus();
  }
  return <div className="min-w-0 text-sm" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={event => {
    if (open && event.key === "Escape") {
      event.stopPropagation();
      event.preventDefault();
      dismiss();
    }
  }}>
    <div className="flex items-center overflow-hidden rounded-[10px] bg-white/[0.075] text-zinc-100">
      <button type="button" disabled={locked || !current?.run} title={current?.detail}
        aria-expanded={selecting ? open : undefined} onClick={selecting ? () => setOpen(!open) : current?.run}
        className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2 hover:bg-white/5 focus-visible:bg-white/10 disabled:opacity-50">
        <Icon size={15} className="shrink-0 text-zinc-400" />{label}
      </button>
      <span className="h-4 w-px bg-white/10" />
      <button ref={toggle} type="button" aria-label="Git actions" disabled={locked}
        aria-expanded={open} aria-controls={open ? list : undefined}
        onClick={() => setOpen(!open)}
        className="grid w-9 self-stretch place-items-center text-zinc-400 hover:bg-white/10 hover:text-white aria-expanded:bg-white/10">
        <ChevronDown size={16} />
      </button>
    </div>
    {open && <div id={list} role="group" aria-label="Choose Git action"
      className="mt-1 rounded-[10px] border border-white/10 bg-black/25 p-1">
      {actions.map(({ id, label, Icon }) => {
        const choice = choices[id];
        return <button key={id} type="button" aria-current={id === selected}
          title={choice?.detail ?? "Unavailable for this checkout"} disabled={locked || !choice?.run}
          className="flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left aria-current:bg-white/[0.06] enabled:hover:bg-white/10 disabled:cursor-not-allowed disabled:text-zinc-500"
          onClick={() => { dismiss(); choice?.run?.(); }}>
          <Icon size={15} className="opacity-75" />{label}
        </button>;
      })}
    </div>}
  </div>;
}

export function SummaryGitActions({ commit, draft }: { commit?: () => void; draft?: () => void }) {
  if (!commit && !draft) return null;
  return <GitActionSplit selected={commit ? "commit" : "commit-and-pr"} choices={{
    commit: { run: commit, detail: commit ? "Review changes before committing" : "Cloud commits are included in a draft PR" },
    "commit-and-push": { detail: draft ? "Cloud pushes are included in a draft PR" : "Standalone push is unavailable here" },
    "commit-and-pr": { run: draft, detail: draft ? "Review changes before creating a GitHub draft PR" : "Draft publication is unavailable here" },
  }} />;
}
