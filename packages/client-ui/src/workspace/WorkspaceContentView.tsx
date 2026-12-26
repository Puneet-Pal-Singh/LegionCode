import { AlertCircle, Folders } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ArtifactView } from "../files/ArtifactView.js";
import { useDevicePreferences } from "../settings/devicePreferences.js";
import { useChangesPanelViewState } from "../review/useChangesPanelViewState.js";
import { DiffViewer } from "../review/DiffViewer.js";
import { WorkspaceFileNavigationBar } from "./WorkspaceFileNavigationBar.js";
import { ResizableWorkspaceRail } from "./ResizableWorkspaceRail.js";
import type { DiffContent } from "@repo/shared-types";
type SelectedFile = {
  path: string;
  content: string;
  startingLineNumber?: number;
};
type SelectedDiff = { path: string; content: DiffContent };

interface WorkspaceContentViewProps {
  selectedFile: SelectedFile | null;
  selectedDiff: SelectedDiff | null;
  isLoading: boolean;
  error?: string | null;
  filesOpen: boolean;
  onToggleFiles: () => void;
  openActions?: ReactNode;
  primaryFileActions?: ReactNode;
  workspaceName?: string;
  filesRail?: ReactNode;
  filesRailMinWidth?: number;
  railPlacement?: "inline" | "overlay";
  contentOverride?: ReactNode;
  pathOverride?: string;
  inlineFileActions?: boolean;
  keepFilesRailMounted?: boolean;
  renderCodePreview?: (file: SelectedFile, wordWrap: boolean) => ReactNode;
}

export function WorkspaceContentView({
  selectedFile,
  selectedDiff,
  isLoading,
  error,
  filesOpen,
  onToggleFiles,
  openActions,
  primaryFileActions,
  workspaceName,
  filesRail,
  filesRailMinWidth,
  railPlacement = "overlay",
  contentOverride,
  pathOverride,
  inlineFileActions = false,
  keepFilesRailMounted = false,
  renderCodePreview,
}: WorkspaceContentViewProps) {
  const { richMarkdown } = useDevicePreferences();
  const { diffLayout, setDiffLayout, wordWrap, setWordWrap } = useChangesPanelViewState();
  const [richPreviewByPath, setRichPreviewByPath] = useState<
    Record<string, boolean>
  >({});
  const selectedPath =
    pathOverride ?? selectedFile?.path ?? selectedDiff?.path ?? "/";
  const previewPath =
    selectedFile && /\.(?:mdx?|html?)$/i.test(selectedFile.path)
      ? selectedFile.path
      : null;
  const richPreview = previewPath
    ? (richPreviewByPath[previewPath] ?? (/\.html?$/i.test(previewPath) || richMarkdown))
    : false;

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <WorkspaceFileNavigationBar
        path={selectedPath}
        content={selectedFile?.content}
        filesOpen={filesOpen}
        wordWrap={wordWrap}
        onWordWrapChange={setWordWrap}
        onOpenFiles={onToggleFiles}
        openActions={openActions}
        primaryFileActions={primaryFileActions}
        workspaceName={workspaceName}
        inlineFileActions={inlineFileActions}
        richPreview={richPreview}
        onRichPreviewChange={
          previewPath
            ? (enabled) =>
                setRichPreviewByPath((current) => ({
                  ...current,
                  [previewPath]: enabled,
                }))
            : undefined
        }
      />
      <div className="flex min-h-0 flex-1">
        <div className="min-w-0 flex-1 overflow-y-auto bg-[#111113]">
          {isLoading ? (
            <div className="flex h-full items-center justify-center">
              <span role="status" className="text-sm text-zinc-400">Loading file…</span>
            </div>
          ) : error ? (
            <FileLoadError message={error} />
          ) : contentOverride !== undefined ? (
            contentOverride
          ) : selectedFile && renderCodePreview && !richPreview ? (
            renderCodePreview(selectedFile, wordWrap)
          ) : selectedFile ? (
            <ArtifactView
              isOpen
              title={selectedFile.path}
              content={selectedFile.content}
              startingLineNumber={selectedFile.startingLineNumber}
              wordWrap={wordWrap}
              richPreview={richPreview}
            />
          ) : selectedDiff ? (
            <DiffViewer
              diff={selectedDiff.content}
              layout={diffLayout}
              onLayoutChange={setDiffLayout}
              className="h-full"
              wordWrap={wordWrap}
              onWordWrapChange={setWordWrap}
              showHeader={false}
            />
          ) : (
            <EmptyFilePreview />
          )}
        </div>
        {(filesOpen || keepFilesRailMounted) && railPlacement === "inline" ? (
          <ResizableWorkspaceRail placement="right" minWidth={filesRailMinWidth} className={`bg-[#111113]${filesOpen ? "" : " hidden"}`}>
            {filesRail}
          </ResizableWorkspaceRail>
        ) : null}
      </div>
    </div>
  );
}

function FileLoadError({ message }: { message: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <AlertCircle size={32} className="text-rose-400" />
      <p className="text-sm font-semibold text-zinc-100">Unable to open file</p>
      <p className="max-w-sm text-xs text-zinc-500">{message}</p>
    </div>
  );
}

function EmptyFilePreview() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <Folders size={38} className="text-zinc-500" />
      <p className="text-sm font-semibold text-zinc-100">Open file</p>
      <p className="text-xs text-zinc-500">
        Select a file from the workspace tree
      </p>
    </div>
  );
}
