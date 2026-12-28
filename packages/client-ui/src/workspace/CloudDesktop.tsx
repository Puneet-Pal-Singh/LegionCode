import { Folder, Globe, LoaderCircle, Terminal } from "lucide-react";
import { useRef, type MouseEvent } from "react";
import type { Inspect } from "./CloudInspection.js";
import { useCloudDesktop, type DesktopStatus } from "./useCloudDesktop.js";

const keys: Record<string, string> = {
  Enter:"Return", Backspace:"BackSpace", ArrowUp:"Up", ArrowDown:"Down",
  ArrowRight:"Right", ArrowLeft:"Left", Home:"Home", End:"End", Delete:"Delete",
  PageUp:"Page_Up", PageDown:"Page_Down",
};

export function CloudDesktop({ inspect, report }: { inspect: Inspect; report: (status: DesktopStatus) => void }) {
  const { frame, status, reconnect, queue, disconnect } = useCloudDesktop(inspect, report);
  const display = useRef<HTMLDivElement>(null);
  const mine = frame?.control === "mine";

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
        if (!mine || e.metaKey || e.altKey || e.key === "Tab" || e.key === "Escape") return;
        const key = keys[e.key] || (/^[ -~]$/.test(e.key) ? e.key : "");
        if (!key || (e.ctrlKey && !/^[a-z]$/i.test(key))) return;
        e.preventDefault(); e.stopPropagation();
        queue.current({key, ctrl:e.ctrlKey});
      }}>
      {frame ? <img src={"data:image/jpeg;base64,"+frame.frame} draggable={false} alt="Cloud desktop" onError={() => disconnect.current()} className="w-full select-none"
        onClick={e => pointer(e,"left")} onContextMenu={e => { e.preventDefault(); pointer(e,"right"); }}
        onWheel={e => pointer(e,e.deltaY < 0 ? "up":"down")} /> :
        <div className="flex flex-col items-center gap-2 p-5 text-center text-sm" role="status">
          {status === "connecting" ? <><LoaderCircle size={18} className="animate-spin"/>Connecting to the Cloud desktop…</> : <>
            {status === "disconnected" ? "Desktop disconnected. Reconnect to resume viewing." : "Desktop unavailable. Check checkout access and connectivity."}
            <button type="button" className="rounded-full bg-white/10 px-4 py-2" onClick={reconnect}>Reconnect</button>
          </>}
        </div>}
    </div>
    {frame && <>
      <p role="status" className="text-center text-xs text-zinc-400">
        {mine ? "You control this desktop." : frame.control === "busy" ? "Another viewer has control."
          : "Viewing only. Take control to open the browser, terminal or files."}
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2 rounded-3xl bg-white/10 p-1.5 text-sm">
        {([["browser", Globe], ["terminal", Terminal], ["files", Folder]] as const).map(([app, Icon]) =>
          <button type="button" key={app} disabled={!mine} title={"Open " + app}
            aria-label={"Open " + app + " on Cloud desktop"} className="rounded-lg p-2 hover:bg-white/10 disabled:opacity-40"
            onClick={() => { queue.current({ app }); display.current?.focus(); }}><Icon size={16}/></button>)}
        {mine && (["Tab", "Escape"] as const).map(key =>
          <button type="button" key={key} className="rounded-lg p-2 hover:bg-white/10"
            aria-label={"Send " + key + " to Cloud desktop"} onClick={() => queue.current({ key, ctrl: false })}>
            {key}
          </button>)}
        <button type="button" className="rounded-full bg-zinc-100 px-4 py-2 font-medium text-zinc-900 disabled:opacity-50"
          disabled={frame.control === "busy"} onClick={() => queue.current(mine ? "release" : "take")}>
          {mine ? "Return control" : "Take over"}
        </button>
      </div>
    </>}
  </div>;
}
