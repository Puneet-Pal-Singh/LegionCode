import { OutputStorage } from "@legioncode/client-ui";
import { DesktopFileView } from "@legioncode/client-ui/files";
import type { ArtifactOpenHandler } from "@legioncode/client-ui";
import { createContext, useContext, useState, useMemo, createRef, type ReactNode, type RefObject } from "react";
import { DesktopFileOpenActions } from "./DesktopFileOpenActions";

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
export function DesktopSavedReads({ scope, thread, show, children }: {
  thread?: string;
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
  const storage = useMemo<React.ContextType<typeof OutputStorage>>(() => thread ? {
    automatic: thread.startsWith("local/"),
    save: async output => (await window.desktop.storage({ action: "save", thread, ...output })).path,
  } : undefined, [thread]);
  return <OutputStorage.Provider value={storage}>
    <ReadContext.Provider value={reader}>{children}</ReadContext.Provider>
  </OutputStorage.Provider>;
}

export const useDesktopSavedRead = () => useContext(ReadContext);

export function SavedReadView({ file, openFiles }: { file: SavedRead; openFiles?: () => void }) {
  const [filesOpen, setFilesOpen] = useState(false);
  return <DesktopFileView
    primaryFileActions={<DesktopFileOpenActions key={file.path} preview={file} />}
    selectedFile={{ path: file.path, content: file.content, startingLineNumber: file.start }}
    isLoading={false} filesOpen={filesOpen}
    onToggleFiles={openFiles ?? (() => setFilesOpen(value => !value))}
    filesRail={<p role="status" className="p-3 text-xs text-zinc-400">Open a workspace to browse files.</p>}
  />;
}
