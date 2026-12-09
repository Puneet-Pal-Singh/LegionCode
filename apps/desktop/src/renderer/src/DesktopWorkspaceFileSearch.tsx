import type { LocalWorkspaceGrant } from "@repo/platform-protocol";
import { File } from "lucide-react";
import { useDeferredValue } from "react";
import { useDesktopFileMentions, type DesktopFileMentionsClient } from "./useDesktopFileMentions";

export function DesktopWorkspaceFileSearch({ client, workspace, query, onSelect }: {
  client: DesktopFileMentionsClient;
  workspace: Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt" | "readiness">;
  query: string;
  onSelect: (path: string) => void;
}) {
  const search = useDeferredValue(query.trim().replace(/^\.\//, ""));
  const slash = search.lastIndexOf("/");
  const prefix = slash > 0 ? search.slice(0, slash) : "";
  const directory = prefix && prefix.split("/").every((part) => part && part !== "." && part !== "..")
    ? prefix : ".";
  const { repoTree, isLoadingRepoTree, repoTreeError, repoTreeNotice, retryRepoTree } = useDesktopFileMentions({
    client, workspace, directory, availability: { available: true },
  });
  const normalizedQuery = search.toLowerCase();
  const matches = repoTree.filter(({ path }) => path.toLowerCase().includes(normalizedQuery));
  if (isLoadingRepoTree) return <p role="status" className="desktop-file-tree-status">Searching files…</p>;
  if (repoTreeError) return (
    <div className="desktop-file-tree-status">
      <p role="alert">File search could not be loaded.</p>
      <button type="button" onClick={retryRepoTree}>Retry</button>
    </div>
  );

  return (
    <div className="desktop-file-search-results" aria-label="File search results">
      {matches.slice(0, 100).map(({ path }) => (
        <button key={path} type="button" title={path} aria-label={path} onClick={() => onSelect(path)}>
          <File size={15} aria-hidden="true" /><span>{path.split("/").at(-1)}</span>
          {path.includes("/") ? <small>{path.slice(0, path.lastIndexOf("/"))}</small> : null}
        </button>
      ))}
      {matches.length === 0 ? <p role="status" className="desktop-file-tree-status">No matching files.</p> : null}
      {repoTreeNotice || matches.length > 100 ? (
        <p role="status" className="desktop-file-tree-status">Type a folder path to narrow the results.</p>
      ) : null}
    </div>
  );
}
