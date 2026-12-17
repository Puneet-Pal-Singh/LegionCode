import { FileDiff, Image, X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../classnames.js";
import { FileTypeIcon } from "../review/FileTypeIcon.js";
import { ContextUsageRing } from "../conversation/context/ContextUsageRing.js";
export type WorkspaceContentTab =
  | { id: string; path: string; kind: "empty" | "sources" | "file" | "diff" }
  | {
      id: string;
      path: string;
      kind: "context";
      budget: { utilizationPercent: number };
    };

interface WorkspaceTabStripProps {
  id?: string;
  ariaLabel: string;
  reviewActive: boolean;
  contentTabs: WorkspaceContentTab[];
  activeContentTabId: string | null;
  onSelectReview: () => void;
  onSelectContent: (id: string) => void;
  onCloseContent: (id: string) => void;
  onCloseReview?: () => void;
  size?: "sidebar" | "fullscreen";
}

export function WorkspaceTabStrip({
  id,
  ariaLabel,
  reviewActive,
  contentTabs,
  activeContentTabId,
  onSelectReview,
  onSelectContent,
  onCloseContent,
  onCloseReview,
  size = "sidebar",
}: WorkspaceTabStripProps) {
  return (
    <div
      id={id}
      role="tablist"
      aria-label={ariaLabel}
      className="flex min-w-0 items-stretch overflow-x-auto scrollbar-hide"
    >
      <WorkspaceTab
        label="Review"
        icon={<FileDiff size={15} />}
        active={reviewActive}
        leading
        size={size}
        onSelect={onSelectReview}
        onClose={onCloseReview}
      />
      {contentTabs.map((tab) => (
        <WorkspaceTab
          key={tab.id}
          label={formatContentTitle(tab.path)}
          icon={<WorkspaceTabIcon tab={tab} />}
          active={!reviewActive && activeContentTabId === tab.id}
          size={size}
          onSelect={() => onSelectContent(tab.id)}
          onClose={() => onCloseContent(tab.id)}
        />
      ))}
    </div>
  );
}

function WorkspaceTabIcon({ tab }: { tab: WorkspaceContentTab }) {
  if (tab.kind === "sources") {
    return <Image size={15} />;
  }
  if (tab.kind === "context") {
    return (
      <ContextUsageRing
        percent={Math.round(tab.budget.utilizationPercent)}
        size={16}
        className="text-current"
      />
    );
  }
  return <FileTypeIcon path={tab.path} size={15} />;
}

function WorkspaceTab({
  label,
  icon,
  active,
  leading = false,
  size,
  onSelect,
  onClose,
}: {
  label: string;
  icon: ReactNode;
  active: boolean;
  leading?: boolean;
  size: "sidebar" | "fullscreen";
  onSelect: () => void;
  onClose?: () => void;
}) {
  return (
    <div
      className={cn(
        "group flex max-w-52 shrink-0 items-center rounded-lg",
        size === "fullscreen" ? "my-1.5 h-9" : "my-1 h-8",
        leading ? (size === "fullscreen" ? "ml-1" : "ml-2") : "ml-1",
        active
          ? "bg-zinc-800/80 text-zinc-100"
          : "text-zinc-500 hover:bg-zinc-900/60",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={active}
        onClick={onSelect}
        title={label}
        className="flex min-w-0 flex-1 items-center gap-2 px-3 text-sm transition-colors hover:text-zinc-100"
      >
        <span className="shrink-0">{icon}</span>
        <span className="truncate">{label}</span>
      </button>
      {onClose ? (
        <button
          type="button"
          onClick={onClose}
          className="mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-zinc-500 opacity-75 transition-colors hover:bg-zinc-700 hover:text-zinc-100 group-hover:opacity-100 focus:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-500"
          aria-label={`Close ${label} tab`}
        >
          <X size={14} strokeWidth={1.75} />
        </button>
      ) : null}
    </div>
  );
}

function formatContentTitle(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}
