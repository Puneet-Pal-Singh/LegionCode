import { DesktopFileView, DesktopVirtualFileTree } from "@legioncode/client-ui/files";
import type { FileExplorerReadPort } from "@legioncode/client-ui";
import { AppServerClientError, parseReadFileOutput, type AppServerClient, type ConversationScope } from "@legioncode/sdk";
import { useCallback, useEffect, useState } from "react";
import { DesktopFileOpenActions } from "./DesktopFileOpenActions";

export type HostedCheckout = { client: AppServerClient; scope: ConversationScope };
type FileRead = { path: string; content: string; startingLineNumber: number; isBinary: boolean } | { path: string; error: string };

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
  const [revision, refresh] = useState(0);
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
      setFile({ isBinary: result.isBinary,
        path, content: parsed?.content ?? result.output, startingLineNumber: (parsed?.offset ?? 0) + 1,
      });
    }).catch(error => { if (active) setFile({ path, error: checkoutError(error) }); });
    return () => { active = false; };
  }, [client, sessionId, runId, turnId, runAttemptId, path, revision]);

  const current = file?.path === path ? file : null;
  const ready = current && "content" in current ? current : null;
  return <DesktopFileView selectedFile={ready && !ready.isBinary ? ready : null}
    primaryFileActions={ready && !ready.isBinary ? <DesktopFileOpenActions key={ready.path} preview={ready} /> : undefined}
    pathOverride={path ?? undefined} isLoading={Boolean(path && !current)}
    isBinary={ready?.isBinary} error={current && "error" in current ? current.error : null}
    filesOpen={open} onToggleFiles={() => setOpen(value => !value)}
    onRefresh={() => refresh(value => value + 1)}
    filesRail={<div className="desktop-sidebar-file-tree flex min-h-0 min-w-0 flex-1 flex-col">
      <DesktopVirtualFileTree key={revision} listFiles={listFiles} query={query} onQueryChange={setQuery} onFileClick={select} />
    </div>} />;
}
