import type { ReactNode } from "react";
import { FileBreadcrumbs } from "./FileBreadcrumbs.js";
import { FileOptionsMenu } from "./FileOptionsMenu.js";
import { FilesToggleButton } from "./FilesToggleButton.js";

interface FileNavigationBarProps {
  path: string;
  wordWrap: boolean;
  onWordWrapChange: (enabled: boolean) => void;
  onOpenFiles: () => void;
  content?: string;
  filesOpen: boolean;
  richPreview?: boolean;
  onRichPreviewChange?: (enabled: boolean) => void;
  openActions?: ReactNode;
  primaryFileActions?: ReactNode;
  workspaceName?: string;
  inlineFileActions?: boolean;
}

export function WorkspaceFileNavigationBar({
  path,
  wordWrap,
  onWordWrapChange,
  onOpenFiles,
  content,
  filesOpen,
  richPreview,
  onRichPreviewChange,
  openActions,
  primaryFileActions,
  workspaceName,
  inlineFileActions = false,
}: FileNavigationBarProps) {
  return (
    <div className={`relative z-40 flex h-[var(--lc-workspace-file-bar-height,60px)] shrink-0 items-center justify-between gap-2 border-b border-zinc-800 bg-[var(--lc-workspace-view-bg,#000)] px-4 py-3${inlineFileActions ? " desktop-files-toolbar" : ""}`}>
      <FileBreadcrumbs path={path} workspaceName={workspaceName} scrollable={inlineFileActions} />

      <div className="flex shrink-0 items-center gap-2">
        {primaryFileActions}
        <FileOptionsMenu
          path={path}
          content={content}
          wordWrap={wordWrap}
          richPreview={richPreview}
          onWordWrapChange={onWordWrapChange}
          onRichPreviewChange={onRichPreviewChange}
          inlineFileActions={inlineFileActions}
        />
        {openActions}
        <FilesToggleButton isOpen={filesOpen} onToggle={onOpenFiles} />
      </div>
    </div>
  );
}
