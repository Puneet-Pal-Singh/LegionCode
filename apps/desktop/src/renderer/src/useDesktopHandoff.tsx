import { useContext, useState } from "react";
import { HandoffHistory, HandoffPreview, useHandoffPreview } from "@legioncode/client-ui";
import type { HandoffMessage } from "@legioncode/sdk";
import { ThreadInputContentSchema } from "@repo/platform-protocol";
import { useProjectNavigation } from "./DesktopProjectNavigation";
import type { Location } from "./desktop-project-sidebar-model";

export interface ReviewedHandoff {
  owner: string;
  from: string;
  to: string;
  destination: Location;
  text: string;
}

const action = "rounded-full bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 disabled:opacity-50";
const panel = "composer-surface mb-2 max-h-[45dvh] overflow-y-auto text-sm text-zinc-200 space-y-2";

export function useDesktopHandoff(location: Location, workspace: string | null, scope: string,
  enabled: boolean, welcome: boolean, input: string, write: (value: string) => void) {
  const { cloud, lists, transfer, setTransfer, open, location: current } = useProjectNavigation();
  const history = useContext(HandoffHistory);
  const [review, setReview] = useState<{ scope: string; owner: string | null; messages: readonly HandoffMessage[] }>();
  const owner = cloud.accountKey;
  const destination = location === "local" ? "cloud" : "local";
  const label = destination === "cloud" ? "Cloud" : "this computer";
  const target = workspace && (location === "local" ? lists.localToCloud : lists.cloudToLocal).get(workspace);
  const active = enabled && current === location;
  const command = active && !welcome && workspace ? {
    name: "handoff", description: "Review this chat and continue on " + label,
    run: () => setReview({ scope, owner, messages: history() }),
  } : undefined;
  if (!active) return { command };
  if (review && review.scope === scope && review.owner === owner && workspace && !welcome) {
    const close = () => setReview(undefined);
    const continueWith = (text: string) => {
      if (!target || !owner) return;
      close();
      setTransfer(text ? { owner, from: workspace, to: target, destination, text } : null);
      open(destination, { kind: "project", id: target });
    };
    return { command, panel: <Review key={scope} messages={review.messages} destination={destination}
      label={label} close={close} onContinue={target && owner ? continueWith : undefined}
      onChoose={!target && owner ? () => { close(); open(destination, { kind: "picker" }); } : undefined} /> };
  }
  // Only an empty new chat in the verified counterpart may receive text.
  // Recheck the reverse mapping after navigation and before touching a draft.
  if (!transfer || !welcome || !owner || transfer.owner !== owner || transfer.destination !== location ||
      transfer.to !== workspace || transfer.from !== target) return { command };
  const valid = ThreadInputContentSchema.safeParse({ text: transfer.text, images: [] }).success;
  return { command, panel: <section aria-label="Continue conversation" className={panel}>
    <details><summary className="cursor-pointer">Reviewed handoff from {location === "cloud" ? "this computer" : "Cloud"}</summary>
      <pre className="mt-2 whitespace-pre-wrap break-words text-xs">{transfer.text}</pre></details>
    <p className="text-xs text-zinc-400">{!valid ? "Choose less history in the original chat." : input ?
      "Clear the draft before inserting the handoff." : "Insert the text, add your next request, then send."}</p>
    <div className="flex items-center justify-end gap-4">
      <button type="button" onClick={() => setTransfer(null)}>Discard</button>
      <button type="button" className={action} disabled={!valid || Boolean(input)}
        onClick={() => { write(transfer.text); setTransfer(null); }}>Insert into draft</button>
    </div>
  </section> };
}

function Review({ messages, destination, label, close, onContinue, onChoose }: {
  messages: readonly HandoffMessage[]; destination: Location; label: string;
  close: () => void; onContinue?: (text: string) => void; onChoose?: () => void;
}) {
  const preview = useHandoffPreview(messages, "", destination);
  return <section aria-label="Review handoff" className={panel}>
    <p>Continue on {label}</p>
    <HandoffPreview {...preview} />
    <p className="text-xs text-zinc-400">Review the text for secrets. Files and uncommitted changes stay here. Nothing is sent until you submit the new draft.</p>
    {!messages.length ? <p role="status">No saved conversation is available yet.</p> :
      !onContinue && <p role="status">{onChoose ? "Link the same GitHub repository in both locations, then retry /handoff." : "Connect your Cloud account to continue."}</p>}
    <div className="flex items-center justify-end gap-4">
      <button type="button" onClick={close}>Cancel</button>
      {onChoose ? <button type="button" className={action} onClick={onChoose}>Choose project</button> :
        <button type="button" className={action} disabled={!onContinue || (preview.mode !== "none" && !preview.prepared.included)}
          onClick={() => onContinue?.(preview.mode === "none" ? "" : preview.prepared.context)}>Open new draft</button>}
    </div>
  </section>;
}
