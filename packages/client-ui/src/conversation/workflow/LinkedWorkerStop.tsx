import { useRef, useState } from "react";
import { useStopConfirmation, type SpawnedChat } from "../hosted/ChatPopup.js";

type Stop = NonNullable<SpawnedChat["stop"]>;

export function LinkedWorkerStop({ title, stop }: { title: string; stop?: Stop }) {
  const [state, setState] = useState<"idle" | "pending" | "error">("idle");
  const busy = useRef(false);
  const { armed, ...confirmation } = useStopConfirmation(() => {
    if (busy.current || !stop) return;
    busy.current = true;
    setState("pending");
    void stop.interrupt().then(() => {
      busy.current = false;
      setState("idle");
    }, () => { busy.current = false; setState("error"); });
  });
  if (!stop && state === "idle") return null;
  if (!stop && state === "error") return <span role="alert">Stop unconfirmed</span>;
  return <button type="button" disabled={state === "pending"}
    aria-label={(armed ? "Confirm stop " : "Stop ") + title}
    className="rounded-lg px-2 py-1 text-xs hover:bg-white/10 disabled:opacity-50"
    {...confirmation}>
    {armed ? "Confirm stop" : state === "pending" ? "Stopping…" : state === "error" ? "Stop unconfirmed · Retry" : "Stop"}
  </button>;
}
