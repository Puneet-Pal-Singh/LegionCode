import { useEffect, useRef, useState } from "react";
import type { CloudInspection, CloudInspectionResult } from "@repo/platform-protocol";
import type { Inspect } from "./CloudInspection.js";

type Request = Extract<CloudInspection, { kind: "desktop" }>;
type Frame = Extract<CloudInspectionResult, { kind: "desktop" }>;
type Command = Request["events"][number] | "take" | "release";
export type DesktopStatus = "connecting" | "connected" | "unavailable" | "disconnected";

export function useCloudDesktop(inspect: Inspect, report: (status: DesktopStatus) => void) {
  const [frame, show] = useState<Frame>();
  const [status, setStatus] = useState<DesktopStatus>("connecting");
  const [revision, retry] = useState(0);
  const queue = useRef<(event: Command) => void>(() => {});
  const disconnect = useRef(() => {});

  useEffect(() => {
    const viewer = crypto.randomUUID();
    const events: Request["events"] = [];
    let active = true;
    let pending = false;
    let connected = false;
    let holding = false;
    let taking = false;
    let releasing = false;
    let command: Request["action"] = "open";
    let timer: ReturnType<typeof setTimeout>;
    let timeout: ReturnType<typeof setTimeout>;
    const send = (action: Request["action"], batch: Request["events"] = []) =>
      inspect({ kind: "desktop", action, viewer, events: batch });
    function transition(next: DesktopStatus) {
      setStatus(next);
      report(next);
    }
    function release() {
      holding = false;
      taking = false;
      void send("release").catch(() => {});
    }
    function stop() {
      if (!active) return;
      active = false;
      clearTimeout(timer);
      clearTimeout(timeout);
      events.length = 0;
      if (holding || taking || releasing) release();
    }
    function lost() {
      if (!active) return;
      stop();
      show(undefined);
      transition(connected ? "disconnected" : "unavailable");
    }
    function visibility() {
      if (document.hidden) lost();
    }
    disconnect.current = lost;
    async function update() {
      if (!active || pending) return;
      if (document.hidden) return lost();
      clearTimeout(timer);
      pending = true;
      const action = command === "watch" && events.length ? "input" : command;
      taking = action === "take";
      command = "watch";
      timeout = setTimeout(lost, 15000);
      try {
        const result = await send(action, action === "input" ? events.splice(0, 32) : []);
        if (result.kind !== "desktop") throw new Error();
        taking = false;
        if (action === "release") releasing = false;
        holding = result.control === "mine";
        if (!active) {
          if (holding) release();
          return;
        }
        if (!holding) events.length = 0;
        // Only display a decoded frame from this viewer. Never retain a stale screenshot.
        const image = new Image();
        image.src = "data:image/jpeg;base64," + result.frame;
        await image.decode();
        if (!active) return;
        show(result);
        if (!connected) transition("connected");
        connected = true;
        timer = setTimeout(update, command !== "watch" || events.length ? 0 : holding ? 500 : 1500);
      } catch {
        lost();
      } finally {
        clearTimeout(timeout);
        pending = false;
      }
    }
    queue.current = event => {
      if (!active || document.hidden) return;
      if (typeof event === "string") {
        if (taking || releasing || command !== "watch") return;
        if (event === "take" ? holding : !holding) return;
        releasing = event === "release";
        command = event;
        events.length = 0;
        void update();
      } else if (holding && !releasing && command === "watch" && events.length < 64) {
        events.push(event);
        if (!pending) {
          clearTimeout(timer);
          timer = setTimeout(update, 40);
        }
      }
    };
    show(undefined);
    transition("connecting");
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", lost);
    window.addEventListener("offline", lost);
    timer = setTimeout(update, 0);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", lost);
      window.removeEventListener("offline", lost);
    };
  }, [inspect, revision, report]);

  return { frame, status, queue, disconnect, reconnect: () => retry(n => n + 1) };
}
