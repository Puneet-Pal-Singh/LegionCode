import { ChatImageGallery, type ChatImageAttachmentDraftBinding } from "@legioncode/client-ui";
import type { LifecycleProjection } from "@legioncode/sdk";
import type { TurnAdmission } from "@repo/platform-protocol";
import { Columns2 } from "lucide-react";
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { LocalPreviewUrlSchema } from "../../shared/desktop-browser";

type Source = { id: string; url: string };
type Admitted = { turnId: string; runAttemptId: string; threadId: string; before: string };
type Comparison = Source & (
  | { phase: "starting" }
  | { phase: "error"; message: string }
  | { phase: "ready"; before: string }
  | (Admitted & ({ phase: "waiting" | "capturing" } | { phase: "finished"; after?: string; message?: string }))
);

// Keep only the most recent comparison, in this view. Screenshots enter the
// normal image pipeline only if the user explicitly attaches them to a draft.
export function usePreviewComparison(scope: string | null) {
  const [canStart, setCanStart] = useState(false);
  const [item, setItem] = useState<Comparison | null>(null);
  const current = useRef<Comparison | null>(null);
  function replace(next: Comparison | null) {
    current.current = next;
    setItem(next);
  }
  useLayoutEffect(() => {
    replace(null);
    return () => { current.current = null; };
  }, [scope]);

  if (!scope) return null;
  return {
    item, canStart, setCanStart,
    dismiss: () => replace(null),
    async start(source: Source) {
      const pending = { ...source, phase: "starting" } as const;
      replace(pending);
      try {
        const before = await window.desktop.captureLocalPreview(source.id, source.url);
        if (current.current === pending) replace({ ...source, phase: "ready", before });
      } catch {
        if (current.current === pending) replace({ ...source, phase: "error", message: "Couldn’t capture the preview. Check the server and try again." });
      }
    },
    admit({ turn, runAttemptId }: TurnAdmission) {
      if (!item || item !== current.current) return;
      if (item.phase === "starting") {
        replace({ ...item, phase: "error", message: "The turn started before the first screenshot was ready. Comparison cancelled." });
      } else if (item.phase === "ready") {
        replace({ ...item, phase: "waiting", turnId: turn.id, threadId: turn.threadId, runAttemptId });
      }
    },
    async finish(completed: boolean) {
      if (item?.phase !== "waiting" || item !== current.current) return;
      if (!completed) {
        replace({ ...item, phase: "finished", message: "Turn stopped before the second screenshot." });
        return;
      }
      const pending = { ...item, phase: "capturing" } as const;
      replace(pending);
      try {
        const after = await window.desktop.captureLocalPreview(item.id, item.url);
        if (current.current === pending) replace({ ...item, phase: "finished", after });
      } catch {
        if (current.current === pending) replace({ ...item, phase: "finished", message: "Couldn’t capture the same preview. Keep the tab and server open." });
      }
    },
  };
}

export const PreviewComparison = createContext<ReturnType<typeof usePreviewComparison>>(null);

export function ComparePreviewButton({ id, url, disabled }: Source & { disabled: boolean }) {
  const comparison = useContext(PreviewComparison);
  if (!comparison || !LocalPreviewUrlSchema.safeParse(url).success) return null;
  const active = comparison.item && !["error", "finished"].includes(comparison.item.phase);
  if (active ? comparison.item?.id !== id : !comparison.canStart) return null;
  const label = active ? "Cancel preview comparison" : "Compare next turn";
  return (
    <button type="button" className="desktop-sidebar-tab-action" aria-pressed={Boolean(active)}
      title={label} aria-label={label} disabled={!active && disabled}
      onClick={() => active ? comparison.dismiss() : void comparison.start({ id, url })}>
      <Columns2 size={16} />
    </button>
  );
}

export function PreviewComparisonStatus({ canStart }: { canStart: boolean }) {
  const comparison = useContext(PreviewComparison);
  // The thread record can retain its most recent run after it settles. Only
  // the active composer knows whether Send starts a turn or queues a message.
  const setCanStart = comparison?.setCanStart;
  useLayoutEffect(() => {
    setCanStart?.(canStart);
    return () => setCanStart?.(false);
  }, [canStart, setCanStart]);
  const item = comparison?.item;
  if (!comparison || !item || item.phase === "finished") return null;
  return (
    <div role="status" className="desktop-browser-capture-message">
      {item.phase === "error" ? item.message :
        item.phase === "starting" ? "Capturing before…" :
        item.phase === "ready" ? "Before captured. Keep the preview open and send your next message." :
        item.phase === "waiting" ? "After will capture when the turn finishes. Keep this tab open." :
        "Capturing after…"}{" "}
      <button className="underline" type="button" onClick={comparison.dismiss}>{item.phase === "error" ? "Dismiss" : "Cancel"}</button>
    </div>
  );
}

function screenshotFile(png: string, name: string) {
  const bytes = Uint8Array.from(atob(png.slice("data:image/png;base64,".length)), character => character.charCodeAt(0));
  return new File([bytes], name, { type: "image/png" });
}

export function PreviewComparisonResult({ projection, draft }: {
  projection: LifecycleProjection;
  draft: ChatImageAttachmentDraftBinding;
}) {
  const comparison = useContext(PreviewComparison);
  const item = comparison?.item;
  const [notice, setNotice] = useState("");
  const matches = item && "turnId" in item && item.turnId === projection.turnId &&
    projection.runtimeAttempt?.threadId === item.threadId && projection.runtimeAttempt.runAttemptId === item.runAttemptId;
  const terminal = projection.terminal;
  useEffect(() => {
    if (matches && terminal && item.phase === "waiting") void comparison?.finish(terminal.state === "completed");
  }, [matches, terminal, item, comparison]);
  if (!comparison || !matches || !terminal) return null;
  if (item.phase !== "finished") return <p role="status">Capturing preview…</p>;
  const { before, after } = item;
  const attach = async () => {
    if (!after) return;
    try {
      await draft.addFiles([screenshotFile(before, "before.png"), screenshotFile(after, "after.png")], "upload");
      setNotice("Review attachments in the composer before sending.");
    } catch {
      setNotice("Couldn’t attach the screenshots.");
    }
  };
  return (
    <section aria-label="Local preview comparison" className="my-3 space-y-2 text-xs text-[var(--lc-color-text-secondary)]">
      <div className="flex items-center gap-3">
        <span className="flex-1">Local preview · 1280 × 800 · Isolated session</span>
        {after && <button className="underline" type="button" disabled={draft.isReading} onClick={() => void attach()}>Attach both</button>}
        <button className="underline" type="button" onClick={comparison.dismiss}>Dismiss</button>
      </div>
      <ChatImageGallery viewed images={[
        { id: "before", name: "Before", mediaType: "image/png", src: before },
        ...(after ? [{ id: "after", name: "After", mediaType: "image/png", src: after }] : []),
      ]} />
      {item.message && <p role="status">{item.message}</p>}
      {before === after && <p>No visible difference between the captures.</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  );
}
