import { Columns2, PanelBottom, Rows2, SquareTerminal, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import type { OpenLocalAgent } from "./DesktopRightPanel";
import type { LocalAgentTab } from "./useDesktopSidebarTabs";
import type { LocalWorkspaceGrant } from "@repo/platform-protocol";
import { DesktopTerminalPanel } from "./DesktopTerminalPanel";

import { panePositions, type TerminalPanes, type TerminalSplit } from "./desktop-terminal-panes";

export function DesktopTerminalGroup({ launch, workspace, panes, agentPane, docked, canSplit, onDock, onSplit, onClose }: {
  workspace: Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt">;
  launch: OpenLocalAgent;
  panes: TerminalPanes;
  agentPane?: { id: string; agent: LocalAgentTab };
  docked: boolean;
  canSplit: boolean;
  onDock: () => void;
  onSplit: (id: string, direction: TerminalSplit) => void;
  onClose: (id: string) => void;
}) {
  const group = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState<string>();
  const positions = panePositions(panes);
  const current = positions.find(({ id }) => id === focused) ?? positions[0]!;
  const dockLabel = docked ? "Move terminal to tab" : "Dock terminal below workspace tools";

  return <div className="desktop-terminal-group" ref={group}
    onKeyDown={(event) => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey || !["BracketLeft", "BracketRight"].includes(event.code)) return;
      const step = event.code === "BracketRight" ? 1 : -1;
      const index = (positions.indexOf(current) + step + positions.length) % positions.length;
      const pane = positions[index]!;
      const input = group.current?.querySelector<HTMLElement>(`[data-terminal-pane="${pane.id}"] textarea`);
      if (input) { event.preventDefault(); input.focus(); }
    }}>
    <div className="desktop-terminal-toolbar" role="group" aria-label="Terminal controls">
      <button type="button" className="desktop-sidebar-tab-action" aria-label="Split terminal side by side"
        title="Split terminal side by side" disabled={!canSplit} onClick={() => onSplit(current.id, "side-by-side")}>
        <Columns2 size={15} />
      </button>
      <button type="button" className="desktop-sidebar-tab-action" aria-label="Split terminal top and bottom"
        title="Split terminal top and bottom" disabled={!canSplit} onClick={() => onSplit(current.id, "stacked")}>
        <Rows2 size={15} />
      </button>
      <button type="button" className="desktop-sidebar-tab-action" aria-label={dockLabel} title={dockLabel} onClick={onDock}>
        {docked ? <SquareTerminal size={15} /> : <PanelBottom size={15} />}
      </button>
      <button type="button" className="desktop-sidebar-tab-action" aria-label="Close terminal pane"
        title="Close terminal pane" onClick={() => onClose(current.id)}>
        <Trash2 size={15} />
      </button>
    </div>
    <div className="desktop-terminal-panes">
      {positions.map(({ id, left, top, width, height }, index) => (
        <div key={id} className="desktop-terminal-pane" data-terminal-pane={id}
          data-current={positions.length > 1 && id === current.id}
          onFocusCapture={() => setFocused(id)}
          onPointerDown={() => setFocused(id)}
          style={{ left: left + "%", top: top + "%", width: width + "%", height: height + "%" }}>
          <DesktopTerminalPanel launch={launch} workspace={workspace} agent={agentPane?.id === id ? agentPane.agent : undefined} label={positions.length === 1 ? "Terminal" : `Terminal pane ${index + 1}`} />
        </div>
      ))}
    </div>
  </div>;
}
