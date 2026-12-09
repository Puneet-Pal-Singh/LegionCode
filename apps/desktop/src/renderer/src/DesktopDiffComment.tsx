import { InlineCommentComposer } from "@legioncode/client-ui";
import type { AnnotationSide } from "@pierre/diffs";

export interface DiffCommentThread {
  side: AnnotationSide;
  lineNumber: number;
  notes: readonly { id: string; body: string }[];
  resolved: boolean;
}

export function DesktopDiffComment({ thread, composing, onReply, onDismiss, onChange }: {
  thread: DiffCommentThread;
  composing: boolean;
  onReply: () => void;
  onDismiss: () => void;
  onChange: (thread: DiffCommentThread) => void;
}) {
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
            <button type="button" className="hover:text-white"
              onClick={() => { onDismiss(); onChange({ ...thread, resolved: !thread.resolved }); }}>
              {thread.resolved ? "Reopen" : "Resolve"}
            </button>
            <button type="button" className="hover:text-red-300"
              onClick={() => { onDismiss(); onChange({ ...thread, notes: [] }); }}>
              Delete thread
            </button>
          </div>
        </section>
      ) : null}
      {composing && !thread.resolved ? (
        <InlineCommentComposer selectedCount={1} onCancel={onDismiss} onAddAnnotation={(body) => {
          onChange({ ...thread, notes: [...thread.notes, { id: crypto.randomUUID(), body }] });
          onDismiss();
        }} />
      ) : null}
    </div>
  );
}
