import { useContext, useLayoutEffect, useRef, useState } from "react";
import { EnvironmentDialog } from "./EnvironmentDialog.js";
import { InspectionContext } from "./useCloudDescription.js";
import { readPrivateRecovery, recoveryRunId, type FailedReply, type RecoveryTarget } from "./privateRecoveryReader.js";

const labels = { head: "Committed", index: "Staged", worktree: "Working tree" };
type Capture = Awaited<ReturnType<typeof readPrivateRecovery>>;

export function PrivateRecovery({ sessionId, turnId, attempt }: FailedReply & { sessionId: string }) {
  const target = useContext(InspectionContext)?.recoveryTarget;
  const [open, show] = useState<RecoveryTarget>();
  useLayoutEffect(() => show(undefined), [target, sessionId, turnId, attempt.threadId, attempt.runAttemptId]);
  if (!target || target.sessionId !== sessionId || !recoveryRunId(turnId)) return null;
  return <>
    <button type="button" className="my-2 rounded border border-white/15 px-3 py-2 text-sm"
      aria-haspopup="dialog" onClick={() => show(target)}>View private recovery</button>
    {open === target && <RecoveryDialog target={target} turnId={turnId} attempt={attempt} close={() => show(undefined)} />}
  </>;
}

function RecoveryDialog({ target, turnId, attempt, close }: FailedReply & { target: RecoveryTarget; close: () => void }) {
  const { threadId, runAttemptId } = attempt;
  const [capture, setCapture] = useState<Capture | null>();
  useLayoutEffect(() => {
    const request = new AbortController();
    let expiry: ReturnType<typeof setTimeout>;
    void readPrivateRecovery(target, { turnId, attempt: { threadId, runAttemptId } }, request.signal).then(result => {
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
  }, [target, turnId, threadId, runAttemptId]);
  return <EnvironmentDialog title="Private recovery" width={840} close={close}>
    <p className="mb-4 text-sm">Read-only patches from this failed reply. Nothing is restored or published.
      Copying puts the selected patch on your clipboard.</p>
    {capture === undefined ? <p role="status">Verifying all three patches…</p> :
      capture === null ? <p role="alert">Recovery is unavailable or incomplete. No patches are shown.</p> :
      <VerifiedPatches capture={capture} />}
  </EnvironmentDialog>;
}

// A system clipboard write can outlive a closed dialog. Never queue patch text.
let pendingWrite: Promise<void> | undefined;

function VerifiedPatches({ capture }: { capture: Capture }) {
  const active = useRef(false);
  const [status, report] = useState<{ pending: boolean; message: string }>();
  useLayoutEffect(() => {
    active.current = true;
    if (pendingWrite) {
      report({ pending: true, message: "Finishing the previous copy…" });
      const clear = () => { if (active.current) report(undefined); };
      void pendingWrite.then(clear, clear);
    }
    return () => { active.current = false; };
  }, []);

  async function copy(patch: Capture["patches"][number]) {
    if (!active.current || Date.now() >= capture.expiresAt || pendingWrite) return;
    report({ pending: true, message: "Copying…" });
    try {
      pendingWrite = navigator.clipboard.writeText(patch.text);
      await pendingWrite;
      if (active.current) report({ pending: false, message: labels[patch.edition] + " patch copied." });
    } catch {
      if (active.current) report({ pending: false, message: "Could not copy. Select the patch text to copy it manually." });
    } finally {
      pendingWrite = undefined;
    }
  }

  return <>
    <p role="status" className="text-sm">{status?.message}</p>
    {capture.patches.map(patch => {
      const label = labels[patch.edition];
      return <section key={patch.edition} className="border-t border-white/10 py-3">
        <div className="flex items-center gap-3">
          <h3 className="grow font-medium">{label}</h3>
          {patch.text && <button type="button" className="rounded bg-white/10 px-3 py-1 text-sm"
            disabled={status?.pending} onClick={() => void copy(patch)}>Copy {label.toLowerCase()} patch</button>}
        </div>
        {patch.text ? <pre tabIndex={0} aria-label={label + " patch"} dir="ltr"
          className="mt-2 max-h-64 select-text overflow-auto rounded bg-black/30 p-3 text-xs">{patch.text}</pre>
          : <p className="text-sm">Empty patch</p>}
      </section>;
    })}
  </>;
}
