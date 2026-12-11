export type TerminalSplit = "side-by-side" | "stacked";
export type TerminalPanes = string | {
  direction: TerminalSplit;
  first: TerminalPanes;
  second: TerminalPanes;
};

export function terminalPaneCount(panes: TerminalPanes): number {
  return typeof panes === "string" ? 1 : terminalPaneCount(panes.first) + terminalPaneCount(panes.second);
}

export function replaceTerminalPane(panes: TerminalPanes, id: string, replacement: TerminalPanes | null): TerminalPanes | null {
  if (typeof panes === "string") return panes === id ? replacement : panes;
  const first = replaceTerminalPane(panes.first, id, replacement);
  const second = replaceTerminalPane(panes.second, id, replacement);
  return first && second ? { ...panes, first, second } : first ?? second;
}

export function panePositions(panes: TerminalPanes, left = 0, top = 0, width = 100, height = 100): {
  id: string; left: number; top: number; width: number; height: number;
}[] {
  if (typeof panes === "string") return [{ id: panes, left, top, width, height }];
  if (panes.direction === "side-by-side") {
    return [
      ...panePositions(panes.first, left, top, width / 2, height),
      ...panePositions(panes.second, left + width / 2, top, width / 2, height),
    ];
  }
  return [
    ...panePositions(panes.first, left, top, width, height / 2),
    ...panePositions(panes.second, left, top + height / 2, width, height / 2),
  ];
}
