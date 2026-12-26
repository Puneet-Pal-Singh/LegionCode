import { Folder, Globe, LoaderCircle, Terminal } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import type { CloudInspection, CloudInspectionResult } from "@repo/platform-protocol";
import type { Inspect } from "./CloudInspection.js";

type Request = Extract<CloudInspection, {kind:"desktop"}>;
type Frame = Extract<CloudInspectionResult, {kind:"desktop"}>;
type Input = Request["events"][number];
const keys: Record<string, string> = {
  Enter:"Return", Escape:"Escape", Backspace:"BackSpace", ArrowUp:"Up", ArrowDown:"Down",
  ArrowRight:"Right", ArrowLeft:"Left", Home:"Home", End:"End", Delete:"Delete",
  PageUp:"Page_Up", PageDown:"Page_Down", Tab:"Tab",
};

export function CloudDesktop({ inspect, terminal }: { inspect: Inspect; terminal?: boolean }) {
  const [frame, show] = useState<Frame>();
  const [error, fail] = useState("");
  const [revision, retry] = useState(0);
  const display = useRef<HTMLDivElement>(null);
  const queue = useRef<(event: Input | "take" | "release") => void>(() => {});
  const mine = frame?.control === "mine";
  useEffect(() => {
    let active = true;
    let pending = false;
    let timer: ReturnType<typeof setTimeout>;
    const viewer = crypto.randomUUID();
    const events: Request["events"] = [];
    let command: Request["action"] = "open";
    let holding = false;
    let launch = terminal;
    const send = (action: Request["action"], batch: Request["events"] = []) =>
      inspect({ kind:"desktop", action, viewer, events: batch });
    const update = async () => {
      if (!active || pending) return;
      clearTimeout(timer);
      if (document.hidden && command === "watch") {
        timer = setTimeout(update, 1000);
        return;
      }
      pending = true;
      const action = command === "watch" && events.length ? "input" : command;
      command = "watch";
      try {
        const result = await send(action, action === "input" ? events.splice(0,32) : []);
        if (result.kind !== "desktop") throw new Error("Invalid desktop frame.");
        holding = result.control === "mine";
        if (!active) {
          if (holding) void send("release").catch(() => {});
          return;
        }
        if (!holding) events.length = 0;
        if (launch && holding) {
          events.push({ app: "terminal" });
          launch = false;
        }
        show(result);
        if (holding && action === "take") display.current?.focus();
        timer = setTimeout(update, command !== "watch" || events.length ? 0 : holding ? 500 : 1500);
      } catch (reason) {
        if (active) {
          active = false;
          show(undefined);
          fail(reason instanceof Error ? reason.message : "Desktop disconnected.");
        }
      } finally {
        pending = false;
      }
    };
    queue.current = event => {
      if (!active) return;
      if (typeof event === "string") {
        command = event;
        events.length = 0;
      } else if (holding && command === "watch") {
        if (events.length >= 64) return;
        events.push(event);
      }
      if (typeof event === "string") void update();
      else if (!pending) { clearTimeout(timer); timer = setTimeout(update, 40); }
    };
    fail("");
    show(undefined);
    timer = setTimeout(update, 0);
    return () => {
      active = false;
      clearTimeout(timer);
      if (holding && !pending) void send("release").catch(() => {});
    };
  }, [inspect, revision, terminal]);

  function pointer(e: MouseEvent, button:"left"|"right"|"up"|"down") {
    if (!mine) return;
    const box = e.currentTarget.getBoundingClientRect();
    const x = Math.max(0, Math.min(1023, Math.floor((e.clientX - box.left)*1024/box.width)));
    const y = Math.max(0, Math.min(767, Math.floor((e.clientY - box.top)*768/box.height)));
    display.current?.focus();
    queue.current({x, y, button});
  }
  return <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-auto p-4">
    <div ref={display} tabIndex={0} role="group" aria-label="Cloud desktop display"
      className="relative grid aspect-[4/3] w-full max-w-[min(1100px,calc(133dvh-250px))] shrink-0 place-items-center overflow-hidden rounded-xl bg-gradient-to-br from-zinc-700 to-slate-900 focus-visible:outline focus-visible:outline-sky-400"
      onKeyDown={e => {
        if (!mine || e.metaKey || e.altKey || (e.key === "Tab" && e.shiftKey)) return;
        const key = keys[e.key] || (/^[ -~]$/.test(e.key) ? e.key : "");
        if (!key || (e.ctrlKey && !/^[a-z]$/i.test(key))) return;
        e.preventDefault(); e.stopPropagation();
        queue.current({key, ctrl:e.ctrlKey});
      }}>
      {frame ? <img src={"data:image/jpeg;base64,"+frame.frame} draggable={false} alt="Live cloud desktop" className="w-full select-none"
        onClick={e => pointer(e,"left")} onContextMenu={e => { e.preventDefault(); pointer(e,"right"); }}
        onWheel={e => pointer(e,e.deltaY < 0 ? "up":"down")} /> :
        <div className="flex flex-col items-center gap-2 p-5 text-center text-sm" role="status">
          {!error && <LoaderCircle size={18} className="animate-spin"/>}
          {error || "Connecting to the Cloud desktop…"}
          {error && <button type="button" className="rounded-full bg-white/10 px-4 py-2" onClick={() => retry(n=>n+1)}>Reconnect</button>}
        </div>}
    </div>
    {frame && <div className="flex flex-wrap items-center justify-center gap-2 rounded-3xl bg-white/10 p-1.5 pl-4 text-sm">
      {mine ? <>
        {([["browser", Globe], ["terminal", Terminal], ["files", Folder]] as const).map(([app,Icon]) =>
          <button type="button" key={app} aria-label={"Open "+app} className="rounded-lg p-2 hover:bg-white/10"
            onClick={() => { queue.current({app}); display.current?.focus(); }}><Icon size={16}/></button>)}
      </> : frame.control === "busy" ? "Another viewer has control" : terminal ? "Take over to open a terminal" : "Viewing desktop"}
      <button type="button" className="rounded-full bg-zinc-100 px-4 py-2 font-medium text-zinc-900 disabled:opacity-50"
        disabled={frame.control === "busy"} onClick={() => queue.current(mine ? "release" : "take")}>
        {mine ? "Return control" : "Take over"}
      </button>
    </div>}
  </div>;
}
