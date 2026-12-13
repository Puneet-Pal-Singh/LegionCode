import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { useEffect, useRef, useState } from "react";
import { harnessLabels, readDevicePreferences, useDevicePreferences } from "@legioncode/client-ui";
import type { OpenLocalAgent } from "./DesktopRightPanel";
import { TerminalHandoff } from "./TerminalHandoff";
import type { LocalAgentTab } from "./useDesktopSidebarTabs";
import type { LocalWorkspaceGrant } from "@repo/platform-protocol";
import "@xterm/xterm/css/xterm.css";
import { TERMINAL_CHUNK_SIZE } from "../../shared/desktop-terminal";

type TerminalWorkspace = Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt">;

const terminalPalette = {
  foreground: "#e4e4e7",
  cursor: "#d0d5e0",
  selectionBackground: "#284465",
  black: "#1c1c20",
  red: "#ea5d68",
  green: "#51c590",
  yellow: "#e6be64",
  blue: "#6aa9fa",
  magenta: "#c592eb",
  cyan: "#42c4d7",
  white: "#d4d4d8",
  brightBlack: "#71717a",
  brightRed: "#fb8190",
  brightGreen: "#7fe0aa",
  brightYellow: "#f8d989",
  brightBlue: "#94c1fc",
  brightMagenta: "#dcb8f5",
  brightCyan: "#74e0ee",
  brightWhite: "#fafafa",
};

function adoptTerminalStyles(element: HTMLElement) {
  const document = element.ownerDocument;
  const sheets = new Map<HTMLStyleElement, CSSStyleSheet>();
  const refresh = (style: HTMLStyleElement, sheet: CSSStyleSheet) => {
    sheet.replaceSync(style.textContent ?? "");
  };
  // xterm 6 writes its renderer CSS into direct children of the screen.
  // Copy only those library-owned styles; terminal output is rendered as text.
  const observer = new MutationObserver((records) => {
    for (const { target } of records) {
      const style = target instanceof HTMLStyleElement ? target : target.parentElement;
      if (!(style instanceof HTMLStyleElement)) continue;
      const sheet = sheets.get(style);
      if (sheet) refresh(style, sheet);
    }
  });
  const screen = element.querySelector(".xterm-screen");
  for (const style of screen?.querySelectorAll<HTMLStyleElement>(":scope > style") ?? []) {
    const sheet = new CSSStyleSheet();
    sheets.set(style, sheet);
    refresh(style, sheet);
    style.remove();
    observer.observe(style, { childList: true, characterData: true, subtree: true });
  }
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, ...sheets.values()];
  return () => {
    observer.disconnect();
    const adopted = new Set(sheets.values());
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => !adopted.has(sheet));
  };
}

export function DesktopTerminalPanel({ workspace, label, agent, launch }: { launch: OpenLocalAgent; workspace: TerminalWorkspace; label: string; agent?: LocalAgentTab }) {
  const draft = agent?.draft;
  const [hasSelection, setHasSelection] = useState(false);
  const [selection, setSelection] = useState<{ text: string; lines: string[] }>();
  const [paste, setPaste] = useState<"ready" | "waiting" | "inserted">("ready");
  const container = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<string | null>("Starting terminal…");
  const { workspaceId, grantedAt } = workspace;
  const { cursorBlink, cursorStyle, terminalSize } = useDevicePreferences();
  const live = useRef<{ terminal: Terminal; fit: FitAddon } | null>(null);

  // Refit the existing emulator without restarting the shell or its agent.
  useEffect(() => {
    if (!live.current) return;
    const { terminal, fit } = live.current;
    terminal.options.cursorBlink = cursorBlink;
    terminal.options.cursorStyle = cursorStyle;
    terminal.options.fontSize = Number(terminalSize);
    if (container.current?.clientWidth && container.current.clientHeight) fit.fit();
  }, [cursorBlink, cursorStyle, terminalSize]);

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    const id = crypto.randomUUID();
    const background = getComputedStyle(host).getPropertyValue("--desktop-terminal-bg").trim();
    const preferences = readDevicePreferences();
    const terminal = new Terminal({
      scrollback: Number(preferences.scrollback),
      fontSize: Number(preferences.terminalSize),
      fontFamily: '"SF Mono", Menlo, Consolas, monospace',
      lineHeight: 1.2,
      macOptionClickForcesSelection: true,
      altClickMovesCursor: false,
      cursorBlink: preferences.cursorBlink,
      cursorStyle: preferences.cursorStyle,
      theme: { ...terminalPalette, background, cursorAccent: background },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host);
    live.current = { terminal, fit };
    const releaseStyles = terminal.element && adoptTerminalStyles(terminal.element);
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
        operation: "open", id, workspaceId, grantedAt, agent: agent?.kind, setup: agent?.setup, model: agent?.model, cols: terminal.cols, rows: terminal.rows,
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
        case "agent_access_changed":
          ready = false;
          setStatus("Could not use the saved key. Reconnect the provider in Coding agents, then open a new session.");
          break;
        case "agent_missing":
          ready = false;
          setStatus(`Install ${agent ? harnessLabels[agent.kind] : "the agent CLI"} on this computer, then open a new tab.`);
          break;
        case "exit":
          ready = false;
          setStatus(`${agent ? harnessLabels[agent.kind] : "Shell"} exited with status ${event.exitCode}.`);
          break;
        case "closed":
          ready = false;
          setStatus("Terminal closed.");
          break;
        case "error": showUnavailable(); break;
      }
    });
    const selectionChange = agent && terminal.onSelectionChange(() => setHasSelection(terminal.hasSelection()));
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
      selectionChange?.dispose();
      dimensions.dispose();
      live.current = null;
      terminal.dispose();
      releaseStyles?.();
      if (started) void window.desktop.terminal({ operation: "close", id }).catch(() => {});
    };
  }, [workspaceId, grantedAt, agent]);

  return (
    <div className="desktop-sidebar-terminal">
      <div ref={container} className="desktop-sidebar-terminal-screen" aria-label={label} />
      {agent && <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
        <button type="button" className="underline" aria-haspopup="dialog"
          onMouseDown={event => event.preventDefault()}
          onClick={() => {
            const terminal = live.current?.terminal;
            if (!terminal) return;
            const text = plainText(terminal.getSelection()).trim();
            // Some TUIs handle mouse selection internally. Offer only the
            // current viewport for manual selection, never the scrollback.
            const lines: string[] = [];
            if (!text) {
              const buffer = terminal.buffer.active;
              for (let i = 0; i < terminal.rows; i++) {
                const line = buffer.getLine(buffer.viewportY + i);
                if (!line) continue;
                const value = plainText(line.translateToString(true));
                if (line.isWrapped && lines.length) lines[lines.length - 1] += value;
                else lines.push(value);
              }
            }
            setSelection({ text, lines: lines.filter(line => line.trim()) });
          }}>{hasSelection ? "Hand off selection" : "Hand off reply"}</button>
        {!hasSelection && <span>Choose visible lines or paste a reply.</span>}
        {selection && <TerminalHandoff agent={agent} selection={selection.text} lines={selection.lines}
          launch={launch} close={() => setSelection(undefined)} />}
      </div>}
      {draft && !status && paste !== "inserted" && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400">
          <button type="button" className="underline" onClick={() => {
            const terminal = live.current?.terminal;
            // Wait until the interactive CLI can accept literal multi-line text.
            // The draft never enters argv, terminal startup or the clipboard.
            if (!terminal?.modes.bracketedPasteMode) return setPaste("waiting");
            terminal.paste(plainText(draft));
            terminal.focus();
            setPaste("inserted");
          }}>Insert handoff</button>
          <span role="status">{paste === "waiting" ? "Wait for the CLI prompt and try again." : "Review in the CLI before sending."}</span>
        </div>
      )}
      {status ? <p role="status" className="desktop-sidebar-terminal-status">{status}</p> : null}
    </div>
  );
}

function plainText(value: string) {
  return value.replace(/\p{Cc}/gu, char => "\t\r\n".includes(char) ? char : "");
}
