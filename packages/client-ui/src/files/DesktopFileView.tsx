import { lazy, Suspense, type ComponentProps } from "react";
import { RotateCw } from "lucide-react";
import { WorkspaceContentView } from "../workspace/WorkspaceContentView.js";

export { DesktopVirtualFileTree } from "./DesktopVirtualFileTree.js";

const CodePreview = lazy(async () => ({
  default: (await import("../review/DesktopDiffSurface.js")).DesktopCodePreview,
}));

type FileViewProps = Pick<ComponentProps<typeof WorkspaceContentView>,
  "selectedFile" | "pathOverride" | "workspaceName" | "primaryFileActions" | "isLoading" |
  "error" | "filesOpen" | "onToggleFiles" | "filesRail"> & {
  onRefresh?: () => void;
  isBinary?: boolean;
};

// Local files, Cloud checkouts and captured reads share the same viewer.
// Partial reads keep their source line numbers through the artifact renderer.
export function DesktopFileView({ onRefresh, isBinary, ...props }: FileViewProps) {
  return (
    <div className="desktop-sidebar-files h-full min-h-0">
      <WorkspaceContentView
        {...props}
        selectedDiff={null}
        railPlacement="inline"
        inlineFileActions
        keepFilesRailMounted
        renderCodePreview={(props.selectedFile?.startingLineNumber ?? 1) > 1 ? undefined : (file, wordWrap) => (
          <Suspense fallback={<p role="status" className="p-4 text-sm text-zinc-400">Loading code…</p>}>
            <CodePreview key={file.path} path={file.path} content={file.content} wordWrap={wordWrap} />
          </Suspense>
        )}
        filesRailMinWidth={136}
        openActions={onRefresh && <button type="button" className="desktop-sidebar-tab-action"
          aria-label="Refresh files" title="Refresh files" onClick={onRefresh}><RotateCw size={16} /></button>}
        contentOverride={
          isBinary ? (
            <p role="status" className="p-4 text-sm text-zinc-400">
              Binary file content is not displayed.
            </p>
          ) : undefined
        }
      />
    </div>
  );
}

export function VSCodeIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" className="desktop-vscode-icon text-[#24a7ed]" aria-hidden="true">
      <path d="M11.2 1 5.3 6.4 2.5 4.3 1 5.6 3.7 8 1 10.4l1.5 1.3 2.8-2.1 5.9 5.4 3.8-1.7V2.7L11.2 1zm0 4.1v5.8L7.2 8l4-2.9z" />
    </svg>
  );
}
