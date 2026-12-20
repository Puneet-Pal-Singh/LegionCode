import { WorkspaceContentView, type FileExplorerReadPort } from "@legioncode/client-ui";
import { AppServerClientError, parseReadFileOutput, type AppServerClient, type ConversationScope } from "@legioncode/sdk";
import { useCallback, useEffect, useState } from "react";
import { DesktopVirtualFileTree } from "./DesktopVirtualFileTree";

export type HostedCheckout = { client: AppServerClient; scope: ConversationScope };
type FileRead = { path: string; content: string; startingLineNumber: number } | { path: string; error: string };

function checkoutError(error: unknown) {
  if (error instanceof AppServerClientError && error.serverError && "operationCode" in error.serverError &&
      error.serverError.operationCode === "CHECKOUT_UNAVAILABLE") {
    return "The task checkout is unavailable. Open Changes for saved edits.";
  }
  return "Could not read the task checkout. Check your connection and try again.";
}

// The parent remounts this view when the admitted attempt changes.
export function DesktopCheckoutFiles({ client, scope }: HostedCheckout) {
  const [path, select] = useState<string | null>(null);
  const [file, setFile] = useState<FileRead | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(true);
  const { sessionId, runId, turnId, runAttemptId } = scope;
  const listFiles: FileExplorerReadPort = useCallback(async (folder, cursor, signal) => {
    if (cursor !== null && typeof cursor !== "number") throw new Error("Invalid checkout offset.");
    signal.throwIfAborted();
    const page = await client.listCheckoutFiles({
      sessionId, runId, turnId, runAttemptId, path: folder, offset: cursor ?? 0,
    }).catch(error => { throw new Error(checkoutError(error)); });
    signal.throwIfAborted();
    return {
      entries: page.entries.map(entry => ({ ...entry, path: folder === "." ? entry.name : folder + "/" + entry.name })),
      nextCursor: page.nextOffset,
    };
  }, [client, sessionId, runId, turnId, runAttemptId]);

  useEffect(() => {
    if (!path) return;
    let active = true;
    setFile(null);
    void client.readCheckoutFile({ sessionId, runId, turnId, runAttemptId, path }).then(result => {
      if (!active) return;
      const parsed = parseReadFileOutput(result.output);
      setFile(result.isBinary ? { path, error: "Binary file content is not displayed." } : {
        path, content: parsed?.content ?? result.output, startingLineNumber: (parsed?.offset ?? 0) + 1,
      });
    }).catch(error => { if (active) setFile({ path, error: checkoutError(error) }); });
    return () => { active = false; };
  }, [client, sessionId, runId, turnId, runAttemptId, path]);

  const current = file?.path === path ? file : null;
  return <div className="desktop-sidebar-files h-full min-h-0">
    <WorkspaceContentView selectedFile={current && "content" in current ? current : null}
      selectedDiff={null} pathOverride={path ?? undefined} isLoading={Boolean(path && !current)}
      error={current && "error" in current ? current.error : null}
      filesOpen={open} onToggleFiles={() => setOpen(value => !value)}
      railPlacement="inline" inlineFileActions keepFilesRailMounted filesRailMinWidth={136}
      filesRail={<div className="desktop-sidebar-file-tree flex min-h-0 min-w-0 flex-1 flex-col">
        <DesktopVirtualFileTree listFiles={listFiles} query={query} onQueryChange={setQuery} onFileClick={select} />
      </div>} />
  </div>;
}
