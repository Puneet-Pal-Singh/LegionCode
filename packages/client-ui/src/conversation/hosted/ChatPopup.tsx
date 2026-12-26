import { createContext, useContext, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, CircleAlert, Cloud, Laptop, LoaderCircle, MessagesSquare, Pause } from "lucide-react";
import type { ActivityContext } from "@repo/platform-protocol";
import { useOutsideDismiss } from "../../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../../hooks/useViewportPopoverPosition.js";
import { activityHarnessName } from "../../navigation/ActivityMarks.js";

export const attention = new Set(["Awaiting assignment", "Waiting for approval", "Waiting for input", "Recovery required", "Failed", "Unavailable", "Needs review"]);
const active = new Set(["Preparing", "Queued", "Working", "Stopping", "Retry scheduled"]);

const Popup = createContext<{ shown: boolean; close: () => void } | null>(null);

export interface SpawnedChat {
  id: string;
  title: string;
  createdAt: string;
  harness?: ActivityContext["harness"];
  role?: ActivityContext["role"];
  phase: string;
  open: () => void;
  stop?: { runId: string; interrupt: () => Promise<void> };
}

export function ChatPopup({ phases, children }: { phases: string[]; children: ReactNode }) {
  const [mode, setMode] = useState<"closed" | "preview" | "open">("closed");
  const shown = mode !== "closed";
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const inside = useMemo(() => [panel], []);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const close = useCallback(() => setMode("closed"), []);
  useOutsideDismiss(trigger, shown, close, { additionalRefs: inside, escapeFocusRef: trigger });
  const position = useViewportPopoverPosition(shown, trigger, panel, {
    placement: "above", align: "start", gap: 6, preferredWidth: 378, minWidth: 280, keepTriggerVisible: true,
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  const leave = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMode(value => value === "preview" ? "closed" : value), 180);
  };
  const keyboard = useRef(false);
  useLayoutEffect(() => {
    if (mode === "open" && position.visibility === "visible" && keyboard.current) {
      keyboard.current = false;
      panel.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    }
  }, [mode, position.visibility]);
  const count = phases.length + (phases.length === 1 ? " chat" : " chats");
  const warning = phases.some(phase => attention.has(phase));
  const running = phases.some(phase => active.has(phase));
  return <div className="mx-2 mb-1.5 w-fit">
    <button ref={trigger} type="button" aria-expanded={shown} aria-haspopup="dialog" aria-controls={id}
      className="inline-flex min-h-8 items-center gap-2 rounded-lg border border-white/10 bg-[var(--lc-color-surface-elevated)] px-2.5 text-sm text-zinc-200 hover:bg-white/10 focus-visible:outline-2 aria-expanded:bg-white/10"
      onPointerEnter={event => {
        clearTimeout(timer.current);
        if (event.pointerType === "mouse") setMode(value => value === "closed" ? "preview" : value);
      }}
      onBlur={event => {
        const next = event.relatedTarget;
        if (next && !panel.current?.contains(next)) close();
      }}
      onPointerLeave={leave}
      onClick={event => {
        keyboard.current = !event.detail && mode !== "open";
        setMode(mode === "open" ? "closed" : "open");
      }}>
      <MessagesSquare size={15} aria-hidden className="text-zinc-400" />
      {count}
      {(warning || running) && <span className={"size-1.5 rounded-full " + (warning ? "bg-amber-400" : "bg-sky-400")}>
        <span className="sr-only">{warning ? "Needs attention" : "Working"}</span>
      </span>}
    </button>
    {/* Keep lifecycle observers and unsent drafts alive while the popup is hidden. */}
    {typeof document !== "undefined" && createPortal(
      <div ref={panel} hidden={!shown} role="dialog" aria-label="Started chats" id={id}
        style={{ ...position, maxHeight: Math.min(position.maxHeight ?? 320, 320) }}
        className="lc-composer-picker ui-surface-popover fixed z-[80] overflow-y-auto overscroll-contain rounded-xl p-1.5"
        onPointerEnter={() => clearTimeout(timer.current)} onPointerLeave={leave}
        onFocus={() => setMode("open")}
        onBlur={event => {
          const next = event.relatedTarget;
          if (next && next !== trigger.current && !event.currentTarget.contains(next)) close();
        }}>
        <Popup.Provider value={{ shown, close }}>{children}</Popup.Provider>
      </div>, document.body)}
  </div>;
}

function ChatAge({ createdAt }: { createdAt: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - Date.parse(createdAt)) / 1000));
  if (!Number.isFinite(seconds)) return null;
  return <time dateTime={createdAt} title="Time since launch" className="tabular-nums">
    {seconds < 60 ? seconds + "s" : seconds < 3600 ? Math.floor(seconds / 60) + "m" : Math.floor(seconds / 3600) + "h"}
  </time>;
}

export function ChatRow({ chat, cloud }: { chat: SpawnedChat; cloud?: boolean }) {
  const popup = useContext(Popup);
  const [stopping, setStopping] = useState(false);
  const [failed, setFailed] = useState(false);
  const phase = stopping ? "Stopping" : chat.phase;
  const working = active.has(phase);
  const alert = attention.has(phase);
  const Icon = cloud ? Cloud : Laptop;
  const location = cloud ? "Cloud" : "Local";
  const harness = chat.harness === "native" ? "Native" : chat.harness && activityHarnessName(chat.harness);
  const context = [location, harness].filter(Boolean).join(" · ");
  const finished = phase === "Completed" || phase === "Stopped" || phase === "Failed";
  const stop = !finished && phase !== "Stopping" ? chat.stop : undefined;
  useEffect(() => {
    if (finished) setFailed(false);
  }, [finished]);
  return <>
    <div className="group/chat flex min-w-0 items-center gap-1 rounded-lg pr-1 text-sm hover:bg-white/10 focus-within:bg-white/10">
      <button type="button" className="flex min-h-10 min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-left focus-visible:outline-2"
        onClick={() => { popup?.close(); chat.open(); }} title={[context, chat.title, phase].join(" · ")}>
        <Icon size={16} className="text-zinc-400" aria-hidden />
        <span className="sr-only">{context}</span>
        {chat.role === "explore" && <span className="shrink-0 rounded bg-white/[0.07] px-1.5 py-0.5 text-xs text-zinc-300">Explore</span>}
        <span dir="auto" className="min-w-0 flex-1 truncate text-zinc-100">{chat.title}</span>
        <span className="sr-only">{phase}</span>
      </button>
      <div className="relative flex min-w-14 items-center justify-end px-1 text-xs text-zinc-400">
        <span aria-hidden className={"inline-flex items-center gap-1.5 " + (stop ?
          "group-hover/chat:invisible group-focus-within/chat:invisible [@media(hover:none)]:invisible" : "")} title={phase}>
          {alert ? <CircleAlert size={14} className="text-amber-300" /> :
            working ? <><LoaderCircle size={14} className="motion-safe:animate-spin" />{popup?.shown && <ChatAge createdAt={chat.createdAt} />}</> :
            phase === "Completed" ? <Check size={14} /> : phase === "Paused" ? <Pause size={14} /> :
            phase}
        </span>
        {popup?.shown && stop && <StopChat key={stop.runId} title={chat.title}
          onConfirm={async () => {
            setStopping(true);
            setFailed(false);
            try { await stop.interrupt(); } catch { setFailed(true); } finally { setStopping(false); }
          }} />}
      </div>
    </div>
    {failed && !finished && <p role="alert" className="px-2 py-1 text-xs text-amber-200">Stop unconfirmed. Open the chat to check its status.</p>}
  </>;
}

const STOP_CONFIRM_MS = 3500;

// Mounted only for the visible popup and keyed to the specific run.
function StopChat({ title, onConfirm }: { title: string; onConfirm: () => Promise<void> }) {
  const [deadline, setDeadline] = useState(0);
  useEffect(() => {
    if (!deadline) return;
    const timer = setTimeout(() => setDeadline(0), Math.max(0, deadline - performance.now()));
    return () => clearTimeout(timer);
  }, [deadline]);
  return <button type="button" aria-label={(deadline ? "Confirm stop " : "Stop ") + title}
    className={"absolute right-0 inline-flex h-7 min-w-12 cursor-pointer items-center justify-center rounded-md px-2 text-[13px] font-medium focus-visible:outline-2 " +
      (deadline ? "bg-red-400/20 text-red-400 hover:bg-red-400/30" :
        "pointer-events-none bg-white/10 text-zinc-100 opacity-0 hover:bg-white/20 group-hover/chat:pointer-events-auto group-hover/chat:opacity-100 group-focus-within/chat:pointer-events-auto group-focus-within/chat:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100")}
    onBlur={() => setDeadline(0)}
    onKeyDown={event => { if (event.repeat) event.preventDefault(); }}
    onClick={event => {
      event.currentTarget.focus({ preventScroll: true });
      const now = performance.now();
      if (now >= deadline) {
        setDeadline(now + STOP_CONFIRM_MS);
        return;
      }
      setDeadline(0);
      void onConfirm();
    }}>{deadline ? "Stop?" : "Stop"}</button>;
}
