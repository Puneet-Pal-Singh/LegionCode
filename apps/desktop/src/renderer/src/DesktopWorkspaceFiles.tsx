import {
  WorkspaceContentView,
  type FileExplorerReadPort,
} from "@legioncode/client-ui";
import { DesktopFileOpenActions } from "./DesktopFileOpenActions";
import { DesktopWorkspaceFileSearch } from "./DesktopWorkspaceFileSearch";
import { DesktopVirtualFileTree } from "./DesktopVirtualFileTree";
import type { DesktopRightPanelControls } from "./DesktopRightPanel";
import type { ComponentProps, ReactNode } from "react";
import { RotateCw } from "lucide-react";
import type { AppServerClient } from "@legioncode/sdk";
import type { LocalWorkspaceGrant, WorkspaceId } from "@repo/platform-protocol";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";

const CodePreview = lazy(async () => ({
  default: (await import("@legioncode/client-ui/diff-surface")).DesktopCodePreview,
}));

const FILE_RAIL_MIN_WIDTH = 136;

type FilesClient = Pick<
  AppServerClient,
  "listWorkspaceFiles" | "readWorkspaceFile" | "listWorkspaceFileMentions"
>;
export interface DesktopWorkspaceFilesProps {
  client: FilesClient;
  workspaceId: WorkspaceId | null;
  workspaceName: string;
  grantedAt: LocalWorkspaceGrant["grantedAt"];
  readiness: LocalWorkspaceGrant["readiness"];
  availability: { available: true } | { available: false; reason: string };
  controls: DesktopRightPanelControls;
  onRefresh: () => void;
}

export function DesktopWorkspaceFiles({
  client,
  workspaceId,
  availability,
  workspaceName,
  grantedAt,
  readiness,
  controls,
  onRefresh,
}: DesktopWorkspaceFilesProps) {
  if (!workspaceId || !availability.available)
    return (
      <UnavailableFiles
        controls={controls}
        reason={
          !workspaceId
            ? "Choose a folder and grant access to browse files."
            : !availability.available
              ? `Workspace files unavailable: ${availability.reason}`
              : ""
        }
      />
    );
  return (
    <WorkspaceFiles
      key={workspaceId}
      client={client}
      workspaceId={workspaceId}
      workspaceName={workspaceName}
      grantedAt={grantedAt}
      readiness={readiness}
      controls={controls}
      onRefresh={onRefresh}
    />
  );
}

function WorkspaceFiles({
  client,
  workspaceId,
  workspaceName,
  grantedAt,
  readiness,
  controls,
  onRefresh,
}: {
  client: FilesClient;
  workspaceId: WorkspaceId;
  workspaceName: string;
  grantedAt: LocalWorkspaceGrant["grantedAt"];
  readiness: LocalWorkspaceGrant["readiness"];
  controls: DesktopRightPanelControls;
  onRefresh: () => void;
}) {
  const [localFilter, setLocalFilter] = useState("");
  const filter = controls.fileFilter ?? { query: localFilter, onChange: setLocalFilter };
  const selectedPath = controls.selectedPath;
  const filesOpen = controls.isFilesOpen;
  const toggleFiles = controls.onToggleFiles;
  const listFiles: FileExplorerReadPort = useCallback(
    async (path, cursor, signal) => {
      if (cursor !== null && typeof cursor !== "string")
        throw new Error("Invalid native directory cursor");
      signal.throwIfAborted();
      const page = await client.listWorkspaceFiles({
        workspaceId,
        path,
        cursor,
      });
      signal.throwIfAborted();
      return {
        entries: page.entries.map((entry) => ({
          name: entry.name,
          path: entry.path,
          type: entry.kind,
          unavailableReason: entry.unavailableReason
            ? "Reserved workspace path"
            : undefined,
        })),
        nextCursor: page.nextCursor,
      };
    },
    [client, workspaceId],
  );
  return (
    <FilePreview
      client={client}
      workspaceId={workspaceId}
      workspaceName={workspaceName}
      path={selectedPath}
      filesOpen={filesOpen}
      onToggleFiles={toggleFiles}
      onRefresh={onRefresh}
      tree={
        <div className="desktop-sidebar-file-tree flex min-h-0 min-w-0 flex-1 flex-col">
          <DesktopVirtualFileTree listFiles={listFiles} query={filter.query} onQueryChange={filter.onChange}
            onFileClick={controls.onSelectFile}
            searchResults={<DesktopWorkspaceFileSearch client={client} workspace={{ workspaceId, grantedAt, readiness }}
              query={filter.query} onSelect={controls.onSelectFile} />} />
        </div>
      }
    />
  );
}

function UnavailableFiles({
  controls,
  reason,
}: {
  controls: DesktopRightPanelControls;
  reason: string;
}) {
  const filesOpen = controls.isFilesOpen;
  const onToggleFiles = controls.onToggleFiles;
  return (
    <div className="desktop-sidebar-files h-full min-h-0">
      <WorkspaceContentView
        selectedFile={null}
        selectedDiff={null}
        isLoading={false}
        filesOpen={filesOpen}
        onToggleFiles={onToggleFiles}
        railPlacement="inline"
        filesRailMinWidth={FILE_RAIL_MIN_WIDTH}
        filesRail={<p role="status" className="p-3 text-xs text-zinc-400">{reason}</p>}
      />
    </div>
  );
}

type PreviewRead = { client: FilesClient; path: string | null } & (
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; output: string; isBinary: boolean }
);
function FilePreview({
  client,
  workspaceId,
  workspaceName,
  path,
  filesOpen,
  onToggleFiles,
  onRefresh,
  tree,
}: {
  client: FilesClient;
  workspaceId: WorkspaceId;
  workspaceName: string;
  path: string | null;
  filesOpen: boolean;
  onToggleFiles: () => void;
  onRefresh: () => void;
  tree: ReactNode;
}) {
  const [read, setRead] = useState<PreviewRead>({
    client,
    path,
    status: "loading",
  });
  useEffect(() => {
    let active = true;
    setRead({ client, path, status: "loading" });
    if (path === null)
      return () => {
        active = false;
      };
    void client
      .readWorkspaceFile({ workspaceId, path })
      .then((result) => {
        if (active) setRead({ client, path, status: "ready", ...result });
      })
      .catch((error: unknown) => {
        if (active)
          setRead({
            client,
            path,
            status: "error",
            message:
              error instanceof Error
                ? error.message
                : "Workspace file could not be read.",
          });
      });
    return () => {
      active = false;
    };
  }, [client, workspaceId, path]);
  const currentRead =
    read.client === client && read.path === path ? read : null;
  const ready = currentRead?.status === "ready" ? currentRead : null;
  return (
    <DesktopFileView
      selectedFile={path && ready && !ready.isBinary ? { path, content: ready.output } : null}
      pathOverride={path ?? undefined}
      workspaceName={workspaceName}
      primaryFileActions={path && ready ? <DesktopFileOpenActions key={path} file={{ workspaceId, path }} /> : undefined}
      isLoading={path !== null && (!currentRead || currentRead.status === "loading")}
      error={currentRead?.status === "error" ? currentRead.message : null}
      filesOpen={filesOpen}
      onToggleFiles={onToggleFiles}
      filesRail={tree}
      onRefresh={onRefresh}
      isBinary={ready?.isBinary}
    />
  );
}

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
        filesRailMinWidth={FILE_RAIL_MIN_WIDTH}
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
