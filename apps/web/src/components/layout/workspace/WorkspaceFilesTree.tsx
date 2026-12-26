import type { CheckoutTurnIdentity } from "../../../services/api/checkoutReads";
import { useState, type RefObject } from "react";
import { FileExplorer, type FileExplorerHandle } from "../../FileExplorer";
import { RepoFileTree } from "../../github/RepoFileTree";
import type { Repository } from "../../../services/GitHubService";
import { TreeFilter } from "@legioncode/client-ui";

export interface WorkspaceFilesTreeProps {
  filter?: { query: string; onChange: (value: string) => void };
  repo: Repository | null;
  isGitHubLoaded: boolean;
  branch: string;
  repoTree: Array<{ path: string; type: string; sha: string }>;
  isLoadingTree: boolean;
  repoTreeError: string | null;
  retryRepoTree: () => void;
  onGitHubFileSelect: (path: string) => void;
  explorerRef: RefObject<FileExplorerHandle | null>;
  sandboxId: string;
  runId: string;
  checkoutTurn?: CheckoutTurnIdentity;
  onLocalFileSelect: (path: string) => void;
}

export function WorkspaceFilesTree({
  repo,
  isGitHubLoaded,
  branch,
  repoTree,
  isLoadingTree,
  repoTreeError,
  retryRepoTree,
  onGitHubFileSelect,
  explorerRef,
  sandboxId,
  runId,
  onLocalFileSelect,
  checkoutTurn,
  filter,
}: WorkspaceFilesTreeProps) {
  const [localQuery, setLocalQuery] = useState("");
  const query = filter?.query ?? localQuery;
  const setQuery = filter?.onChange ?? setLocalQuery;
  const hasOwnedTurn = checkoutTurn !== undefined;

  const scope = JSON.stringify([
    sandboxId,
    runId,
    checkoutTurn?.turnId,
    checkoutTurn?.runAttemptId,
    repo?.full_name,
    branch,
  ]);
  const [choice, setChoice] = useState<{
    scope: string;
    source: "checkout" | "repository";
  } | null>(null);
  const source =
    choice?.scope === scope
      ? choice.source
      : hasOwnedTurn
        ? "checkout"
        : repo
          ? "repository"
          : "checkout";
  const tree =
    source === "repository" && repo ? (
      <RepoFileTree
        owner={repo.owner.login}
        repo={repo.name}
        branch={branch}
        tree={repoTree}
        isLoading={isLoadingTree || !isGitHubLoaded}
        loadError={repoTreeError}
        onRetry={retryRepoTree}
        filterQuery={query}
        onFileSelect={onGitHubFileSelect}
      />
    ) : hasOwnedTurn ? (
      <FileExplorer
        ref={explorerRef}
        sessionId={sandboxId}
        runId={runId}
        checkoutTurn={checkoutTurn}
        filterQuery={query}
        onFileClick={onLocalFileSelect}
      />
    ) : (
      <p className="px-4 py-3 text-xs text-zinc-400">
        Start a task to browse its checkout.
      </p>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {repo ? (
        <div
          className="flex gap-1 border-b border-zinc-800 p-2"
          role="group"
          aria-label="File source"
        >
          <button
            type="button"
            aria-pressed={source === "checkout"}
            disabled={!hasOwnedTurn}
            className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 aria-pressed:bg-zinc-800 disabled:opacity-40"
            onClick={() => {
              setChoice({ scope, source: "checkout" });
              setQuery("");
            }}
          >
            Task checkout
          </button>
          <button
            type="button"
            aria-pressed={source === "repository"}
            className="rounded px-2 py-1 text-xs text-zinc-300 hover:bg-zinc-800 aria-pressed:bg-zinc-800"
            onClick={() => {
              setChoice({ scope, source: "repository" });
              setQuery("");
            }}
          >
            Repository
          </button>
        </div>
      ) : null}
      <TreeFilter value={query} onChange={setQuery} />
      <div className="min-h-0 flex-1 overflow-y-auto">{tree}</div>
    </div>
  );
}
