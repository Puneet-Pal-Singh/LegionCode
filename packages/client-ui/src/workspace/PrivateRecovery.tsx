import { useContext, useLayoutEffect, useState } from "react";
import { EnvironmentDialog } from "./EnvironmentDialog.js";
import { InspectionContext } from "./useCloudDescription.js";
import { failedReview, readPrivateRecovery, type FailedReview } from "./privateRecoveryReader.js";

const labels = { head: "Committed", index: "Staged", worktree: "Working tree" };
type Capture = Awaited<ReturnType<typeof readPrivateRecovery>>;

export function PrivateRecovery({ turnId }: { turnId: string }) {
  const target = useContext(InspectionContext)?.recoveryTarget;
  const [selection, select] = useState<{ target: typeof target; turnId: string; review: FailedReview | null }>();
  const [open, show] = useState<FailedReview>();
  useLayoutEffect(() => {
    select(undefined);
    show(undefined);
    if (!target) return;
    const request = new AbortController();
    void failedReview(target, turnId, request.signal).then(review => {
      if (review && !request.signal.aborted) select({ target, turnId, review });
    }).catch(() => {
      if (!request.signal.aborted) select({ target, turnId, review: null });
    });
    return () => request.abort();
  }, [target, turnId]);
  if (!selection || selection.target !== target || selection.turnId !== turnId) return null;
  const { review } = selection;
  if (!review) return <p role="status" className="px-3 py-2 text-xs">Private recovery unavailable for this reply.</p>;
  return <>
    <button type="button" className="mx-3 my-2 self-start rounded border border-white/15 px-3 py-2 text-sm"
      aria-haspopup="dialog" onClick={() => show(review)}>View private recovery</button>
    {open === review && <RecoveryDialog review={review} close={() => show(undefined)} />}
  </>;
}

function RecoveryDialog({ review, close }: { review: FailedReview; close: () => void }) {
  const [capture, setCapture] = useState<Capture | null>();
  useLayoutEffect(() => {
    const request = new AbortController();
    let expiry: ReturnType<typeof setTimeout>;
    void readPrivateRecovery(review, request.signal).then(result => {
      if (request.signal.aborted) return;
      setCapture(result);
      const checkExpiry = () => {
        const remaining = result.expiresAt - Date.now();
        if (remaining <= 0) setCapture(null);
        else expiry = setTimeout(checkExpiry, Math.min(remaining, 2_147_483_647));
      };
      checkExpiry();
    }).catch(() => { if (!request.signal.aborted) setCapture(null); });
    return () => {
      request.abort();
      clearTimeout(expiry);
    };
  }, [review]);
  return <EnvironmentDialog title="Private recovery" width={840} close={close}>
    <p className="mb-4 text-sm">Read-only patches from this failed reply. Nothing is restored or published.
      Copying puts the selected patch on your clipboard.</p>
    {capture === undefined ? <p role="status">Verifying all three patches…</p> :
      capture === null ? <p role="alert">Recovery is unavailable or incomplete. No patches are shown.</p> :
      capture.patches.map(patch => <Patch key={patch.edition} patch={patch} expiresAt={capture.expiresAt} />)}
  </EnvironmentDialog>;
}

function Patch({ patch, expiresAt }: { patch: Capture["patches"][number]; expiresAt: number }) {
  const [status, report] = useState("");
  const label = labels[patch.edition];
  async function copy() {
    if (Date.now() >= expiresAt) return report("Recovery expired.");
    try {
      await navigator.clipboard.writeText(patch.text);
      report("Copied.");
    } catch {
      report("Could not copy. Select the patch text to copy it manually.");
    }
  }
  return <section className="border-t border-white/10 py-3">
    <div className="flex items-center gap-3">
      <h3 className="grow font-medium">{label}</h3>
      {patch.text && <button type="button" className="rounded bg-white/10 px-3 py-1 text-sm"
        onClick={() => void copy()}>Copy {label.toLowerCase()} patch</button>}
    </div>
    <p role="status" className="text-sm">{status}</p>
    {patch.text ? <pre tabIndex={0} aria-label={label + " patch"} dir="ltr"
      className="mt-2 max-h-64 select-text overflow-auto rounded bg-black/30 p-3 text-xs">{patch.text}</pre>
      : <p className="text-sm">Empty patch</p>}
  </section>;
}
