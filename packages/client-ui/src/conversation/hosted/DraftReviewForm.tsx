import { FileDiff, GitBranch, Github } from "lucide-react";
import { useAppAccount } from "../../account/AccountProvider.js";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../actionStyles.js";
import { ChangeStats } from "../chat-message/DiffStatistics.js";
import type { DraftReview } from "./PairedDraft.js";

const input = "ui-input w-full min-w-0 px-3 py-2 text-sm text-zinc-100";

function Patch({ text }: { text: string }) {
  // Keep the entire patch selectable without mounting thousands of line nodes.
  const lines = text.split("\n", 1001);
  return <pre className="max-h-52 overflow-auto border-t border-white/10 bg-black/20 p-2 font-mono text-xs leading-5">
    {lines.length > 1000 ? text : lines.map((line, i) => {
      const color = line.startsWith("diff --git ") || /^(---|\+\+\+) /.test(line) ? "text-zinc-400"
        : line.startsWith("@@") ? "text-sky-300"
        : line.startsWith("+") ? "bg-emerald-400/10 text-emerald-300"
        : line.startsWith("-") ? "bg-rose-400/10 text-rose-300" : "";
      return <span key={i} className={color}>{line}{i < lines.length - 1 && "\n"}</span>;
    })}
  </pre>;
}

export function PairedDraft({ review, onConfirm, onCancel }: {
  review: DraftReview; onConfirm?: () => void; onCancel?: () => void;
}) {
  const identity = useAppAccount()?.user.commitIdentity;
  const author = identity?.state === "ready" ? identity.identity : undefined;
  const email = author?.authorEmail.endsWith("@users.noreply.github.com") ? author.authorEmail : "";
  const { files, patch } = review.diff;
  return <form className={"grid min-w-0 grid-cols-1 gap-4 text-sm " +
    (onCancel ? "" : "rounded-[10px] border border-white/10 p-3")} onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? "").trim();
    onConfirm?.();
    review.decide({ title: field("title"), authorName: field("name"), authorEmail: field("email"), body: field("body") });
  }} onKeyDown={event => {
    if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
  }}>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-zinc-300">
      <span className="flex min-w-0 items-center gap-2 break-all"><Github size={16} className="shrink-0" />{review.repository}</span>
      <span className="flex min-w-0 items-center gap-2 break-all"><GitBranch size={15} className="shrink-0" />{review.branch}</span>
      <code title={review.sha} className="text-xs text-zinc-400">{review.sha.slice(0, 12)}</code>
    </div>
    {review.retry && <p role="alert" className="text-amber-300">No branch was published. Check repository access and the original base before trying again.</p>}
    <div className="overflow-hidden rounded-[10px] border border-white/10">
      <div className="max-h-32 overflow-auto">
        {files.map(file => <div key={file.path} className="flex items-center gap-2 px-3 py-2">
          <FileDiff size={15} className="shrink-0 text-zinc-400" />
          <span className="min-w-0 flex-1 break-all">{file.previousPath && file.previousPath !== file.path && file.previousPath + " → "}{file.path}</span>
          <span className="text-xs text-zinc-400">{file.status}</span>
          {file.additions !== null && file.deletions !== null && <ChangeStats {...file} />}
        </div>)}
      </div>
      <details open>
        <summary className="cursor-pointer border-t border-white/10 px-3 py-2 text-zinc-300 hover:bg-white/5">
          Review patch · {files.length} {files.length === 1 ? "file" : "files"}
        </summary>
        <Patch text={patch} />
      </details>
    </div>
    <label className="grid gap-1.5">Commit and draft title
      <input className={input} name="title" required pattern=".*\S.*" maxLength={256}
        defaultValue={review.retry?.title ?? review.title} placeholder="Summarize the change" />
    </label>
    <label className="grid gap-1.5">Draft description
      <textarea className={input} rows={2} name="body" defaultValue={review.retry?.body} maxLength={8192} placeholder="Add context for reviewers (optional)" />
    </label>
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="grid gap-1.5">Commit author
        <input className={input} name="name" defaultValue={review.retry?.authorName ?? author?.authorName} required pattern=".*\S.*" maxLength={100} />
      </label>
      <label className="grid gap-1.5">Commit email
        <input className={input} name="email" defaultValue={review.retry?.authorEmail ?? email} type="email" required maxLength={200} placeholder="Visible in Git history" />
      </label>
    </div>
    {review.workspace && <p className="text-xs text-zinc-400">GitHub will receive all reviewed changes on a new branch targeting {review.branch}.</p>}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" className={SECONDARY_BUTTON} onClick={onCancel ?? (() => review.decide())}>{onCancel ? "Cancel" : "Skip"}</button>
      <button className={PRIMARY_BUTTON} type="submit"><Github size={15} />Commit, push &amp; create draft PR</button>
    </div>
  </form>;
}
