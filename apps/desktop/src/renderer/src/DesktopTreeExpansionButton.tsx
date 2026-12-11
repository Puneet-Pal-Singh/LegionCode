import type { FileTree } from "@pierre/trees";
import { useFileTreeSelector } from "@pierre/trees/react";
import { ChevronsDownUp, ChevronsUpDown } from "lucide-react";
import { useRef } from "react";

function getExpandedDirectories(model: FileTree) {
  return model.getVisibleRows(0, model.getVisibleCount())
    .filter((row) => row.kind === "directory" && row.isExpanded)
    .map((row) => row.path);
}

export function DesktopTreeExpansionButton({ model, directories, disabled = false }: {
  model: FileTree;
  directories: readonly string[];
  disabled?: boolean;
}) {
  const previousExpansion = useRef<readonly string[]>([]);
  const expanded = useFileTreeSelector(model, (tree) => getExpandedDirectories(tree).length > 0);
  const label = expanded ? "Collapse folders" : "Expand folders";
  const Icon = expanded ? ChevronsDownUp : ChevronsUpDown;

  function toggle() {
    if (expanded) {
      const paths = getExpandedDirectories(model);
      previousExpansion.current = [...paths];
      for (const path of paths.reverse()) {
        const item = model.getItem(path);
        if (item && "collapse" in item) item.collapse();
      }
      return;
    }
    const paths = previousExpansion.current.length ? previousExpansion.current : directories;
    for (const path of paths) {
      const item = model.getItem(path);
      if (item && "expand" in item) item.expand();
    }
  }

  return (
    <button type="button" className="desktop-sidebar-tab-action" title={label} aria-label={label}
      disabled={disabled || (!expanded && directories.length === 0 && previousExpansion.current.length === 0)}
      onClick={toggle}>
      <Icon size={16} aria-hidden="true" />
    </button>
  );
}
