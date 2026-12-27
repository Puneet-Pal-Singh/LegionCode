import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRightLeft, ChevronRight, Laptop, Trash2, X } from "lucide-react";
import { prepareAgentHandoff, type AppServerClient, type ReviewedHandoffSnapshot } from "@legioncode/sdk";

interface Props {
  client: AppServerClient;
  owner: string;
  workspaceId: string;
  repository: string;
  startDraft: (context: string) => Promise<void>;
}

const dialogIcon = "lc-dialog-icon inline-flex items-center justify-center p-2 disabled:opacity-50";

export function LocalChatHandoffs(props: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="inline-flex items-center justify-center rounded-lg p-2 text-zinc-400 hover:bg-white/10 hover:text-zinc-100 disabled:opacity-50" title="Handoff from Desktop" aria-label="Handoff"
      aria-haspopup="dialog" onClick={() => setOpen(true)}><ArrowRightLeft size={17} /></button>
    {open && <HandoffDialog {...props} close={() => setOpen(false)} />}
  </>;
}

function HandoffDialog({ client, owner, workspaceId, repository, startDraft, close }: Props & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<readonly ReviewedHandoffSnapshot[]>();
  const [selected, select] = useState<ReviewedHandoffSnapshot>();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    let current = true;
    void client.reviewedHandoffs({ action: "list", owner, workspaceId }).then(result => {
      if (current) setItems(result.items);
    }).catch(() => { if (current) setError("Couldn’t load handoffs. Reopen to try again."); });
    return () => { current = false; dialog.close(); };
  }, [client, owner, workspaceId]);

  async function act(item: ReviewedHandoffSnapshot, remove: boolean) {
    if (busy || item.workspaceId !== workspaceId) return;
    setBusy(true);
    setError("");
    try {
      if (remove) {
        const result = await client.reviewedHandoffs({ action: "delete", owner, workspaceId, id: item.id });
        setItems(result.items);
        select(undefined);
        setConfirmDelete(false);
      } else {
        const history = item.messages.map((message, index) => ({ ...message, id: String(index) }));
        const draft = prepareAgentHandoff(history, "", { mode: "history", bytes: 32_000, activity: false });
        if (!draft.included || draft.shortened || draft.omitted) {
          setError("This copy is too large for a draft. Share less history from Desktop.");
          return;
        }
        await startDraft(draft.context);
        close();
      }
    } catch {
      setError(remove ? "Couldn’t remove the copy. Check your connection." : "Couldn’t open the Cloud draft. Your copy is still available.");
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={ref} aria-labelledby="handoff-title" onCancel={event => {
    event.preventDefault();
    if (!busy) close();
  }} className="lc-dialog-surface m-auto w-[min(34rem,92vw)] p-5">
    <div className="flex items-center gap-2">
      {selected && <button type="button" className={dialogIcon} aria-label="Back to handoffs" disabled={busy}
        onClick={() => { select(undefined); setConfirmDelete(false); setError(""); }}><ArrowLeft size={16} /></button>}
      <div className="min-w-0 flex-1">
        <h2 id="handoff-title" className="font-semibold">{selected ? "Local chat · Read only" : "Handoff from Desktop"}</h2>
        <p className="truncate text-xs lc-dialog-muted">{repository}</p>
      </div>
      <button type="button" aria-label="Close" disabled={busy} className={dialogIcon} onClick={close}><X size={17} /></button>
    </div>
    <div className="mt-4 max-h-[52dvh] overflow-y-auto text-sm">
      {!items && !error && <p role="status">Loading handoffs…</p>}
      {items?.length === 0 && <p className="lc-dialog-muted">In a linked local chat on Desktop, open Handoff and share a read-only copy. Your files stay on your computer.</p>}
      {selected ? selected.messages.map((message, index) => <article key={index} className="mb-4">
        <strong className="text-xs lc-dialog-muted">{message.role === "user" ? "You" : "Assistant"}</strong>
        <p className="whitespace-pre-wrap break-words leading-relaxed">{message.text}</p>
      </article>) : items?.map(item => <button key={item.id} type="button" onClick={() => select(item)}
        className="flex w-full items-center gap-3 rounded-xl px-2 py-3 text-left hover:bg-[var(--lc-color-border-subtle)]">
        <Laptop size={17} /><span className="min-w-0 flex-1">
          <span className="block truncate">{item.messages.find(m => m.role === "user")?.text ?? item.messages[0]?.text}</span>
          <span className="text-xs lc-dialog-muted">{new Date(item.createdAt).toLocaleString()}</span>
        </span><ChevronRight size={15} />
      </button>)}
    </div>
    {error && <p role="alert" className="mt-3 text-sm text-amber-300">{error}</p>}
    {selected && <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--lc-color-border-subtle)] pt-3 text-sm">
      {confirmDelete ? <>
        <p>Remove this Web copy? The original stays on Desktop.</p>
        <button type="button" className="lc-dialog-button px-3 py-1.5" disabled={busy} onClick={() => setConfirmDelete(false)}>Cancel</button>
        <button type="button" disabled={busy} className="text-red-300" onClick={() => void act(selected, true)}>Remove copy</button>
      </> : <>
        <button type="button" className={dialogIcon} disabled={busy} aria-label="Remove Web copy" onClick={() => setConfirmDelete(true)}><Trash2 size={16} /></button>
        <span className="text-xs lc-dialog-muted">Opens a new draft</span>
        <button type="button" className="lc-dialog-primary px-4 py-2 font-medium"
          disabled={busy} onClick={() => void act(selected, false)}>Continue in Cloud</button>
      </>}
    </div>}
  </dialog>;
}
