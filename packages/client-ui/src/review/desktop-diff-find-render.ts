import { layoutRect } from "../layoutGeometry.js";
import { VirtualizedFileDiff, type FileDiff } from "@pierre/diffs";
import type { DiffCommentThread } from "./DesktopDiffComment.js";
import type { DiffMatch } from "./DesktopDiffFind.js";

const highlightName = "legion-diff-match";

export function clearDiffHighlight() {
  CSS.highlights.delete(highlightName);
}

export function revealDiffMatch(container: HTMLElement, viewer: FileDiff<DiffCommentThread>, match: DiffMatch, scroll: boolean) {
  const rows = container.shadowRoot?.querySelectorAll<HTMLElement>(`[data-line="${match.line}"]`);
  const row = [...(rows ?? [])].find((element) => {
    const column = element.closest("[data-additions], [data-deletions]");
    if (column) return column.hasAttribute("data-" + match.side);
    return (element.dataset.lineType === "change-deletion") === (match.side === "deletions");
  });
  if (!row) {
    if (scroll && viewer instanceof VirtualizedFileDiff) {
      const position = viewer.getLinePosition(match.line, match.side);
      const viewport = container.closest(".desktop-diff-scroll");
      if (position && viewport) {
        viewport.scrollTop += layoutRect(container).top - layoutRect(viewport).top
          + position.top - viewport.clientHeight / 2;
      }
    }
    return false;
  }
  if (scroll) row.scrollIntoView({ block: "center", inline: "nearest" });
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let cursor = 0;
  let started = false;
  for (let token = walker.nextNode(); token; token = walker.nextNode()) {
    const size = token.textContent?.length ?? 0;
    if (!started && cursor + size > match.offset) {
      range.setStart(token, match.offset - cursor);
      started = true;
    }
    const end = match.offset + match.length;
    if (started && cursor + size >= end) {
      range.setEnd(token, end - cursor);
      CSS.highlights.set(highlightName, new Highlight(range));
      break;
    }
    cursor += size;
  }
  return true;
}
