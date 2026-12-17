import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { ReviewFileStatus } from "./ChangeItem.js";
import { ChevronDown, ChevronRight } from "lucide-react";
import { FileTypeIcon } from "./FileTypeIcon.js";

interface ReviewFileStackProps<TFile extends ReviewFileStatus> {
  files: TFile[];
  selectedFile: TFile | null;
  emptyLabel: string;
  onSelectFile: (file: TFile) => void;
  children: ReactNode;
  allCollapsed: boolean;
  renderScrollContainer?: (children: ReactNode, className: string) => ReactNode;
  revealSelection?: boolean;
  onToggleFile?: (file: TFile) => void;
}

export function ReviewFileStack<TFile extends ReviewFileStatus>({
  files,
  selectedFile,
  emptyLabel,
  onSelectFile,
  children,
  allCollapsed,
  renderScrollContainer,
  revealSelection = false,
  onToggleFile,
}: ReviewFileStackProps<TFile>) {
  const [collapsedPath, setCollapsedPath] = useState<string | null>(null);
  const selectedPath = selectedFile?.path ?? (onToggleFile ? null : files[0]?.path ?? null);

  if (files.length === 0) {
    return (
      <div className="ui-surface-section flex flex-1 items-center justify-center p-4 text-sm text-zinc-500">
        {emptyLabel}
      </div>
    );
  }

  const handleSelect = (file: TFile) => {
    if (onToggleFile) {
      onToggleFile(file);
      return;
    }
    if (file.path === selectedPath) {
      setCollapsedPath((previous) =>
        previous === file.path ? null : file.path,
      );
    } else {
      setCollapsedPath(null);
      onSelectFile(file);
    }
  };

  const cards = files.map((file) => {
    const isSelected = file.path === selectedPath;
    const isExpanded =
      !allCollapsed && isSelected && collapsedPath !== file.path;
    return (
      <ReviewFileCard
        key={file.path}
        file={file}
        isSelected={isSelected}
        isExpanded={isExpanded}
        revealSelection={revealSelection && isSelected}
        onSelect={() => handleSelect(file)}
      >
        {isExpanded ? children : null}
      </ReviewFileCard>
    );
  });
  const className = "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto scrollbar-hide";
  return renderScrollContainer
    ? renderScrollContainer(cards, className)
    : <div className={className}>{cards}</div>;
}

function ReviewFileCard({
  file,
  isSelected,
  isExpanded,
  revealSelection,
  onSelect,
  children,
}: {
  file: ReviewFileStatus;
  isSelected: boolean;
  isExpanded: boolean;
  revealSelection: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  const headerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (revealSelection) headerRef.current?.scrollIntoView({ block: "start", inline: "nearest" });
  }, [revealSelection]);

  return (
    <section className="shrink-0 bg-black">
      <button
        type="button"
        ref={headerRef}
        onClick={onSelect}
        className={`sticky top-0 z-10 flex w-full items-center gap-3 border-y border-zinc-800 px-4 py-3 text-left transition-colors ${
          isSelected
            ? "bg-zinc-900 text-white"
            : "bg-zinc-950 text-zinc-300 hover:bg-zinc-900"
        }`}
        aria-pressed={isSelected}
        aria-expanded={isExpanded}
      >
        {isExpanded ? (
          <ChevronDown size={16} className="shrink-0 text-zinc-400" />
        ) : (
          <ChevronRight size={16} className="shrink-0 text-zinc-400" />
        )}
        <FileTypeIcon path={file.path} size={17} />
        <span
          className="min-w-0 flex-1 truncate font-mono text-sm"
          style={{ direction: "rtl", textAlign: "left" }}
        >
          {formatReviewPath(file.path)}
        </span>
        <span className="flex shrink-0 items-center gap-2 font-mono text-sm font-semibold">
          <span className="text-emerald-400">
            {file.additions === null ? "—" : `+${file.additions}`}
          </span>
          <span className="text-red-400">
            {file.deletions === null ? "—" : `-${file.deletions}`}
          </span>
        </span>
      </button>
      {isExpanded ? <div>{children}</div> : null}
    </section>
  );
}

function formatReviewPath(path: string): string {
  const parts = path.split("/");
  if (parts.length <= 4) {
    return path;
  }

  return `.../${parts.slice(-4).join("/")}`;
}
