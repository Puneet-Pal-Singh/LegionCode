import { ArtifactView, type ArtifactOpenHandler } from "@legioncode/client-ui";
import { createContext, useContext, useMemo, createRef, type ReactNode, type RefObject } from "react";

export type SavedRead = {
  kind: "file";
  id: string;
  title: string;
  path: string;
  content: string;
  start?: number;
};

type Reader = {
  open: ArtifactOpenHandler;
  destination: RefObject<((file: SavedRead) => void) | null>;
};
const ReadContext = createContext<Reader | null>(null);

// Bind the transcript to this workspace's mounted sidebar. The file content
// is the tool's captured window, never a new read of a mutable workspace.
export function DesktopSavedReads({ scope, show, children }: {
  scope: string;
  show: (visible: boolean) => void;
  children: ReactNode;
}) {
  const destination = useMemo(() => createRef<(file: SavedRead) => void>(), [scope]);
  const reader = useMemo<Reader>(() => ({
    destination,
    open(path, content, options) {
      if (!destination.current) return;
      destination.current({
        kind: "file", id: "saved-read", path, title: path.split(/[\\/]/u).at(-1) || path,
        content, start: options?.startingLineNumber,
      });
      show(true);
    },
  }), [show, destination]);
  return <ReadContext.Provider value={reader}>{children}</ReadContext.Provider>;
}

export const useDesktopSavedRead = () => useContext(ReadContext);

export function SavedReadView({ file }: { file: SavedRead }) {
  return <div className="flex min-w-0 flex-1 flex-col">
    <div title={file.path} className="truncate border-b border-zinc-800 px-4 py-2 text-sm text-zinc-400">
      Saved read · {file.path}
    </div>
    <div className="min-h-0 flex-1">
      {file.content ? <ArtifactView isOpen title={file.path} content={file.content} startingLineNumber={file.start} />
        : <p className="p-4 text-sm text-zinc-400">This read returned no saved lines.</p>}
    </div>
  </div>;
}
