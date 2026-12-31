import { useLayoutEffect, useRef, useState } from "react";
import type { SpawnedChat } from "../hosted/ChatPopup.js";

type Stop = NonNullable<SpawnedChat["stop"]>;

export function LinkedWorkerStop({ title, stop }: { title: string; stop?: Stop }) {
  const [state, setState] = useState<"idle" | "pending" | "error">("idle");
  const busy = useRef(false);
  const [deadline, setDeadline] = useState(0);
  useLayoutEffect(() => {
    if (!deadline) return;
    const timer = setTimeout(() => setDeadline(0), Math.max(0, deadline - performance.now()));
    return () => clearTimeout(timer);
  }, [deadline]);
  if (!stop && state === "idle") return null;
  if (!stop && state === "error") return <span role="alert">Stop unconfirmed</span>;
  return <button type="button" disabled={state === "pending"} onBlur={() => setDeadline(0)}
    aria-label={(deadline ? "Confirm stop " : "Stop ") + title}
    className="rounded-lg px-2 py-1 text-xs hover:bg-white/10 disabled:opacity-50"
    onClick={() => {
      if (busy.current || !stop) return;
      if (performance.now() >= deadline) return setDeadline(performance.now() + 3500);
      setDeadline(0);
      busy.current = true;
      setState("pending");
      void stop.interrupt().then(() => {
        busy.current = false;
        setState("idle");
      }, () => { busy.current = false; setState("error"); });
    }}>
    {deadline ? "Confirm stop" : state === "pending" ? "Stopping…" : state === "error" ? "Stop unconfirmed · Retry" : "Stop"}
  </button>;
}
