import { InlineCommentComposer } from "./InlineCommentComposer.js";
import { UserRound } from "lucide-react";
import { useState } from "react";
import type { AnnotationSide } from "@pierre/diffs";

export type DiffCommentNote = { id: string; body: string; createdAt: string };

export interface DiffCommentThread {
  side: AnnotationSide;
  lineNumber: number;
  notes: readonly DiffCommentNote[];
  resolved: boolean;
}

function CommentHeader({ line }: { line: string }) {
  return <header className="desktop-review-comment-header">
    <span className="desktop-review-comment-avatar" aria-hidden="true"><UserRound size={15} /></span>
    <span>You</span>
    <span className="desktop-review-comment-line">{line}</span>
  </header>;
}

export function DesktopDiffComment({ thread, composing, onReply, onDismiss, onChange, onQueue, queuedIds, onRemoveDraft }: {
  thread: DiffCommentThread;
  composing: boolean;
  onReply: () => void;
  onDismiss: () => void;
  onChange: (thread: DiffCommentThread) => void;
  onQueue?: (notes: readonly DiffCommentNote[]) => boolean;
  queuedIds?: ReadonlySet<string>;
  onRemoveDraft?: (ids: readonly string[]) => void;
}) {
  const [draftError, setDraftError] = useState(false);
  const line = `Line ${thread.side === "deletions" ? "L" : "R"}${thread.lineNumber}`;
  const queued = thread.notes.length > 0 && thread.notes.every(({ id }) => queuedIds?.has(id));
  const queue = (notes: readonly DiffCommentNote[]) => {
    if (onQueue) setDraftError(!onQueue(notes));
  };
  const discardDraft = () => {
    onRemoveDraft?.(thread.notes.map(({ id }) => id));
    setDraftError(false);
  };
  return (
    <div className="desktop-review-comment">
      {thread.notes.length ? (
        <section aria-label={`Comments on ${line}`} className="desktop-review-comment-card">
          <CommentHeader line={line} />
          {thread.resolved ? <p className="desktop-review-comment-body text-zinc-400">Resolved thread</p> : (
            <ul className="desktop-review-comment-body">
              {thread.notes.map((note) => <li key={note.id}>{note.body}</li>)}
            </ul>
          )}
          <div className="desktop-review-comment-actions">
            {thread.resolved ? null : (
              <button type="button" onClick={onReply}>Reply</button>
            )}
            {onQueue && !thread.resolved ? queued ? <span>In chat draft</span> : (
              <button type="button" onClick={() => queue(thread.notes)}>Add to chat</button>
            ) : null}
            <button type="button"
              onClick={() => {
                if (!thread.resolved) discardDraft();
                onDismiss();
                onChange({ ...thread, resolved: !thread.resolved });
              }}>
              {thread.resolved ? "Reopen" : "Resolve"}
            </button>
            <button type="button" aria-label="Delete comment thread"
              onClick={() => { discardDraft(); onDismiss(); onChange({ ...thread, notes: [] }); }}>
              Delete
            </button>
          </div>
          {draftError ? <p role="status" className="mt-2 text-xs text-amber-300">
            The chat draft is full. Remove or send some review comments, then add this one again.
          </p> : null}
        </section>
      ) : null}
      {composing && !thread.resolved ? (
        <InlineCommentComposer selectedCount={1} className="desktop-review-comment-card desktop-review-comment-editor"
          header={<CommentHeader line={line} />} onCancel={onDismiss} onAddAnnotation={(body) => {
            const note = { id: crypto.randomUUID(), body, createdAt: new Date().toISOString() };
            queue([note]);
            onChange({ ...thread, notes: [...thread.notes, note] });
            onDismiss();
          }} />
      ) : null}
    </div>
  );
}
