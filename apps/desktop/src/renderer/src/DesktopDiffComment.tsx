import { InlineCommentComposer } from "@legioncode/client-ui";
import { useState } from "react";
import type { AnnotationSide } from "@pierre/diffs";

export type DiffCommentNote = { id: string; body: string; createdAt: string };

export interface DiffCommentThread {
  side: AnnotationSide;
  lineNumber: number;
  notes: readonly DiffCommentNote[];
  resolved: boolean;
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
  const queued = thread.notes.length > 0 && thread.notes.every(({ id }) => queuedIds?.has(id));
  const queue = (notes: readonly DiffCommentNote[]) => {
    if (onQueue) setDraftError(!onQueue(notes));
  };
  const discardDraft = () => {
    onRemoveDraft?.(thread.notes.map(({ id }) => id));
    setDraftError(false);
  };
  return (
    <div className="min-w-0 whitespace-normal px-3 py-2 font-sans text-sm">
      {thread.notes.length ? (
        <section aria-label={`Comments on ${thread.side === "deletions" ? "old" : "new"} line ${thread.lineNumber}`}
          className="max-w-3xl rounded-md border border-zinc-700 bg-[#19191b] p-3 text-zinc-200">
          {thread.resolved ? <p className="text-zinc-400">Resolved thread</p> : (
            <ul className="space-y-2">
              {thread.notes.map((note) => (
                <li key={note.id}>
                  <span className="font-medium">You</span>
                  <p className="whitespace-pre-wrap break-words text-zinc-300">{note.body}</p>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-zinc-400">
            {thread.resolved ? null : (
              <button type="button" className="hover:text-white" onClick={onReply}>Reply</button>
            )}
            {onQueue && !thread.resolved ? queued ? <span>In chat draft</span> : (
              <button type="button" className="hover:text-white" onClick={() => queue(thread.notes)}>Add to chat</button>
            ) : null}
            <button type="button" className="hover:text-white"
              onClick={() => {
                if (!thread.resolved) discardDraft();
                onDismiss();
                onChange({ ...thread, resolved: !thread.resolved });
              }}>
              {thread.resolved ? "Reopen" : "Resolve"}
            </button>
            <button type="button" className="hover:text-red-300"
              onClick={() => { discardDraft(); onDismiss(); onChange({ ...thread, notes: [] }); }}>
              Delete thread
            </button>
          </div>
          {draftError ? <p role="status" className="mt-2 text-xs text-amber-300">
            The chat draft is full. Remove or send some review comments, then add this one again.
          </p> : null}
        </section>
      ) : null}
      {composing && !thread.resolved ? (
        <InlineCommentComposer selectedCount={1} onCancel={onDismiss} onAddAnnotation={(body) => {
          const note = { id: crypto.randomUUID(), body, createdAt: new Date().toISOString() };
          queue([note]);
          onChange({ ...thread, notes: [...thread.notes, note] });
          onDismiss();
        }} />
      ) : null}
    </div>
  );
}
