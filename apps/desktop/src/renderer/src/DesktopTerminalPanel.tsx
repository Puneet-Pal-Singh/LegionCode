import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { useEffect, useRef, useState } from "react";
import type { LocalWorkspaceGrant } from "@repo/platform-protocol";
import "@xterm/xterm/css/xterm.css";
import { TERMINAL_CHUNK_SIZE } from "../../shared/desktop-terminal";

type TerminalWorkspace = Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt">;

export function DesktopTerminalPanel({ workspace }: { workspace: TerminalWorkspace }) {
  const container = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<string | null>("Starting terminal…");
  const { workspaceId, grantedAt } = workspace;

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    const id = crypto.randomUUID();
    const theme = getComputedStyle(host);
    const terminal = new Terminal({
      scrollback: 5000,
      fontSize: 12,
      fontFamily: 'ui-monospace, Menlo, Consolas, monospace',
      cursorBlink: true,
      theme: {
        background: theme.getPropertyValue("--lc-workspace-view-bg").trim(),
        foreground: theme.getPropertyValue("--lc-color-text-primary").trim(),
        cursor: theme.getPropertyValue("--lc-color-text-primary").trim(),
      },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    let started = false;
    let ready = false;
    let disposed = false;

    const showUnavailable = () => {
      ready = false;
      if (!disposed) setStatus("The terminal could not be started or its connection was lost.");
    };
    const resize = () => {
      if (!host.clientWidth || !host.clientHeight) return;
      fit.fit();
      if (started) return;
      started = true;
      void window.desktop.terminal({
        operation: "open", id, workspaceId, grantedAt, cols: terminal.cols, rows: terminal.rows,
      }).catch(showUnavailable);
    };
    const sendSize = ({ cols, rows }: { cols: number; rows: number }) => {
      if (ready) void window.desktop.terminal({ operation: "resize", id, cols, rows }).catch(showUnavailable);
    };
    const unsubscribe = window.desktop.onTerminalEvent((event) => {
      if (event.id !== id) return;
      switch (event.type) {
        case "ready":
          ready = true;
          setStatus(null);
          sendSize(terminal);
          if (host.clientWidth) terminal.focus();
          break;
        case "output":
          terminal.write(event.data, () => {
            if (!disposed && event.data.length)
              void window.desktop.terminal({ operation: "ack", id, size: event.data.length }).catch(showUnavailable);
          });
          break;
        case "exit":
          ready = false;
          setStatus(`Shell exited with status ${event.exitCode}.`);
          break;
        case "closed":
          ready = false;
          setStatus("Terminal closed.");
          break;
        case "error": showUnavailable(); break;
      }
    });
    const input = terminal.onData((value) => {
      if (!ready) return;
      let offset = 0;
      while (offset < value.length) {
        let end = Math.min(offset + TERMINAL_CHUNK_SIZE, value.length);
        const last = value.charCodeAt(end - 1);
        if (end < value.length && last >= 0xd800 && last <= 0xdbff) end--;
        void window.desktop.terminal({ operation: "write", id, data: value.slice(offset, end) }).catch(showUnavailable);
        offset = end;
      }
    });
    const dimensions = terminal.onResize(sendSize);
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    return () => {
      disposed = true;
      observer.disconnect();
      unsubscribe();
      input.dispose();
      dimensions.dispose();
      terminal.dispose();
      if (started) void window.desktop.terminal({ operation: "close", id }).catch(() => {});
    };
  }, [workspaceId, grantedAt]);

  return (
    <div className="desktop-sidebar-terminal">
      <div ref={container} className="desktop-sidebar-terminal-screen" aria-label="Terminal" />
      {status ? <p role="status" className="desktop-sidebar-terminal-status">{status}</p> : null}
    </div>
  );
}
