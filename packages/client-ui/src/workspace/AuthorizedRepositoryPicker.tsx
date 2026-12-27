import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookMarked,
  Check,
  GitBranch,
  ExternalLink,
  Github,
  Lock,
  Search,
} from "lucide-react";
import { AppServerClientError, AppServerTransportError } from "@legioncode/sdk";
import type { AppServerClient, RepositoryReadBranch as Branch, RepositoryReadRepository as Repository } from "@legioncode/sdk";
import { readDevicePreferences } from "../settings/devicePreferences.js";
import { WorkspaceBranchField } from "./WorkspaceBranchField.js";
import { WorkspaceDialogFrame } from "./WorkspaceDialogFrame.js";

export type AuthorizedRepositoryReadPort = Pick<AppServerClient, "listRepositories" | "listRepositoryBranches">;
export interface AuthorizedRepositoryPickerProps {
  accountId: string | null;
  readPort: AuthorizedRepositoryReadPort;
  onManageGitHubAccess: () => void;
  onRepoSelect: (repo: Repository, branch: string) => void | Promise<void>;
  onClose?: () => void;
}

type LoadState = "loading" | "ready" | "error";

function repositoryFailure(error: unknown): "error" | "denied" {
  if (!(error instanceof AppServerClientError)) return "error";
  if (error.serverCode === "unauthorized" || error.serverCode === "forbidden") return "denied";
  const status = error.cause instanceof AppServerTransportError ? error.cause.statusCode : undefined;
  return status === 401 || status === 403 ? "denied" : "error";
}

export function AuthorizedRepositoryPicker({
  accountId,
  readPort,
  onManageGitHubAccess,
  onRepoSelect,
  onClose,
}: AuthorizedRepositoryPickerProps) {
  const [{ repositoryScope: type, repositorySort: sort, requireBranchChoice }] = useState(readDevicePreferences);
  const searchRef = useRef<HTMLInputElement>(null);
  const repositoryRequestRef = useRef(0);
  const branchRequestRef = useRef(0);

  useEffect(() => {
    return () => {
      branchRequestRef.current += 1;
    };
  }, []);
  const [repos, setRepos] = useState<Repository[]>([]);
  const [query, setQuery] = useState("");
  const [selectedRepo, setSelectedRepo] = useState<Repository | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [selectedBranch, setSelectedBranch] = useState("");
  const [repoState, setRepoState] = useState<LoadState | "denied">("loading");
  const [branchState, setBranchState] = useState<LoadState>("ready");
  const [isOpening, setIsOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const currentAccountId = accountId;
  const [repositoryScope, setRepositoryScope] = useState({ accountId, readPort });
  const accountDataIsCurrent = repositoryScope.accountId === currentAccountId && repositoryScope.readPort === readPort;
  const visibleRepos = useMemo(
    () => (accountDataIsCurrent ? repos : []),
    [accountDataIsCurrent, repos],
  );
  const visibleSelectedRepo = accountDataIsCurrent ? selectedRepo : null;
  const visibleRepoState = accountDataIsCurrent ? repoState : "loading";

  const loadRepositories = async () => {
    const requestId = ++repositoryRequestRef.current;
    setRepositoryScope({ accountId: currentAccountId, readPort });
    setRepos([]);
    setSelectedRepo(null);
    setSelectedBranch("");
    setBranches([]);
    setBranchState("ready");
    setOpenError(null);
    setRepoState("loading");
    try {
      const { repositories: nextRepos } = await readPort.listRepositories({ type, sort });
      if (requestId !== repositoryRequestRef.current) return;
      setRepositoryScope({ accountId: currentAccountId, readPort });
      setRepos(nextRepos);
      setRepoState("ready");
    } catch (error) {
      if (requestId === repositoryRequestRef.current) setRepoState(repositoryFailure(error));
    }
  };

  useEffect(() => {
    const requestId = ++repositoryRequestRef.current;
    branchRequestRef.current += 1;
    void readPort.listRepositories({ type, sort })
      .then(({ repositories: nextRepos }) => {
        if (requestId !== repositoryRequestRef.current) return;
        setRepositoryScope({ accountId: currentAccountId, readPort });
        setSelectedRepo(null);
        setSelectedBranch("");
        setBranches([]);
        setBranchState("ready");
        setRepos(nextRepos);
        setRepoState("ready");
      })
      .catch((error: unknown) => {
        if (requestId !== repositoryRequestRef.current) return;
        setRepos([]);
        setSelectedRepo(null);
        setSelectedBranch("");
        setBranches([]);
        setBranchState("ready");
        setOpenError(null);
        setRepositoryScope({ accountId: currentAccountId, readPort });
        setRepoState(repositoryFailure(error));
      });
    return () => {
      if (repositoryRequestRef.current === requestId) {
        repositoryRequestRef.current += 1;
      }
      branchRequestRef.current += 1;
    };
  }, [currentAccountId, readPort, type, sort]);

  const filteredRepos = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return visibleRepos;
    return visibleRepos.filter((repo) =>
      `${repo.full_name} ${repo.description ?? ""} ${repo.language ?? ""}`
        .toLowerCase()
        .includes(normalized),
    );
  }, [query, visibleRepos]);

  const selectRepository = async (repo: Repository) => {
    const requestId = ++branchRequestRef.current;
    setSelectedRepo(repo);
    setSelectedBranch(repo.default_branch);
    setBranches([]);
    setBranchState("loading");
    setOpenError(null);
    try {
      const { branches: branchList } = await readPort.listRepositoryBranches({
        owner: repo.owner.login,
        repo: repo.name,
      });
      if (requestId !== branchRequestRef.current) return;
      const sortedBranches = sortBranchesForRepoPicker(
        branchList,
        repo.default_branch,
      );
      setBranches(sortedBranches);
      setSelectedBranch(
        requireBranchChoice ? "" : sortedBranches.some((branch) => branch.name === repo.default_branch)
          ? repo.default_branch
          : (sortedBranches[0]?.name ?? ""),
      );
      setBranchState("ready");
    } catch {
      if (requestId === branchRequestRef.current) setBranchState("error");
    }
  };

  const openWorkspace = async () => {
    if (
      !selectedRepo ||
      !selectedBranch ||
      branchState !== "ready" ||
      !branches.some((branch) => branch.name === selectedBranch) ||
      isOpening
    )
      return;
    setIsOpening(true);
    setOpenError(null);
    try {
      await onRepoSelect(selectedRepo, selectedBranch);
    } catch {
      setOpenError("Could not add this project. Try again.");
      setIsOpening(false);
    }
  };

  const formatActivityDate = (value: string) =>
    new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    }).format(new Date(value));

  return (
    <WorkspaceDialogFrame
      className="lc-repository-picker"
      initialFocusRef={searchRef}
      labelledBy="repository-picker-title"
      onClose={onClose}
      closeDisabled={isOpening}
      closeLabel="Close repository picker"
    >
      <section className="flex min-h-0 flex-col overflow-y-auto">
        <header className="shrink-0 px-5 pt-4">
          <h1 id="repository-picker-title" className="flex min-h-9 items-center gap-2.5 pr-10 text-xl font-semibold tracking-tight">
            <Github size={18} aria-hidden="true" /> Add a project
          </h1>
          {type !== "all" && <p className="mt-1 text-sm lc-dialog-muted">
            {type === "owner" ? "Showing repositories you own." : "Showing repositories with member access."}
          </p>}
          <div className="lc-repository-search lc-dialog-control px-3">
            <Search aria-hidden="true" size={16} />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search repositories"
              placeholder="Search repositories…"
              className="min-w-0 flex-1 bg-transparent text-base text-[var(--lc-color-text-primary)] outline-none placeholder:text-[var(--lc-color-text-secondary)]"
            />
            {visibleRepoState === "ready" && (
              <span className="text-sm tabular-nums" aria-live="polite">
                {filteredRepos.length}<span className="sr-only"> repositories</span>
              </span>
            )}
          </div>
        </header>

        <div className="lc-repository-list">
          {visibleRepoState === "loading" ? (
            <StatusRow
              label="Loading authorized repositories…"
            />
          ) : visibleRepoState === "denied" ? (
            <StatusRow
              icon={<Github size={17} />}
              label="Allow GitHub repository access to choose a project."
              action="Manage GitHub access"
              onAction={onManageGitHubAccess}
            />
          ) : visibleRepoState === "error" ? (
            <StatusRow
              icon={<AlertCircle size={17} />}
              label="Repository access could not be loaded."
              action="Retry"
              onAction={() => void loadRepositories()}
            />
          ) : filteredRepos.length === 0 ? (
            <div className="flex h-full min-h-56 flex-col items-center justify-center px-4 text-center">
              <Github size={22} className="lc-dialog-muted" />
              <h2 className="mt-4 text-sm font-semibold">
                {repos.length > 0
                  ? "No matching repositories"
                  : "No repositories are available"}
              </h2>
              <p className="mt-1 text-sm lc-dialog-muted">
                {repos.length > 0
                  ? "Try another repository name."
                  : "Grant access on GitHub, then refresh this list."}
              </p>
              {repos.length === 0 ? (
                <button
                  type="button"
                  onClick={onManageGitHubAccess}
                  className="mt-5 inline-flex min-h-10 items-center gap-2 lc-dialog-button px-3 text-sm font-medium"
                >
                  Manage GitHub access <ExternalLink size={13} />
                </button>
              ) : null}
            </div>
          ) : (
            filteredRepos.map((repo) => {
              const selected = visibleSelectedRepo?.id === repo.id;
              return (
                <button key={repo.id} type="button" className="lc-repository-row"
                  disabled={isOpening} aria-pressed={selected} onClick={() => void selectRepository(repo)}>
                  {repo.private ? <Lock size={16} aria-label="Private" /> : <BookMarked size={16} aria-hidden="true" />}
                  <span className="min-w-0">
                    <span className="block truncate text-base font-medium text-[var(--lc-color-text-primary)]" title={repo.full_name}>
                      <span className="font-normal lc-dialog-muted">{repo.owner.login}/</span>{repo.name}
                    </span>
                    <span className="mt-0.5 flex items-center gap-1.5 text-sm">
                      {repo.language && <span className="mr-1.5 shrink-0">{repo.language}</span>}
                      <GitBranch aria-hidden="true" size={12} className="shrink-0" />
                      <span className="truncate">{repo.default_branch}</span>
                    </span>
                  </span>
                  <time dateTime={repo.updated_at} className="hidden text-sm sm:block">
                    {formatActivityDate(repo.updated_at)}
                  </time>
                  {selected && <Check className="text-[var(--lc-color-text-primary)]" size={16} aria-hidden="true" />}
                </button>
              );
            })
          )}
        </div>

        <footer className="shrink-0 border-t border-[var(--lc-color-border-subtle)] px-5 py-3">
          {visibleSelectedRepo ? (
            <div className="mb-3 flex flex-wrap items-end gap-3">
              <WorkspaceBranchField
                id="repository-branch"
                state={branchState}
                value={selectedBranch}
                branches={branches}
                defaultBranch={visibleSelectedRepo.default_branch}
                disabled={isOpening}
                onChange={setSelectedBranch}
                onRetry={() => void selectRepository(visibleSelectedRepo)}
              />
              <button
                type="button"
                onClick={() => void openWorkspace()}
                disabled={
                  !selectedBranch || branchState !== "ready" || isOpening
                }
                className="lc-dialog-primary flex h-10 shrink-0 items-center justify-center gap-2 px-4 text-base font-medium disabled:cursor-not-allowed"
              >
                {isOpening ? "Adding project…" : "Add project"}
              </button>
            </div>
          ) : null}
          {openError ? (
            <p role="alert" className="mb-3 text-sm text-red-300">
              {openError}
            </p>
          ) : null}
          <div className="flex items-center justify-between text-sm">
            {(visibleRepoState === "ready" && visibleRepos.length > 0) || visibleRepoState === "error" ? (
              <button
                type="button"
                onClick={onManageGitHubAccess}
                className="inline-flex items-center gap-2 lc-dialog-muted hover:underline"
              >
                Manage GitHub access <ExternalLink size={13} />
              </button>
            ) : (
              <span />
            )}
            {onClose ? (
              <button
                type="button"
                disabled={isOpening}
                onClick={onClose}
                className="lc-dialog-button px-3 py-1.5 font-medium disabled:opacity-40"
              >
                Cancel
              </button>
            ) : null}
          </div>
        </footer>
      </section>
    </WorkspaceDialogFrame>
  );
}

function StatusRow({
  icon,
  label,
  action,
  onAction,
}: {
  icon?: React.ReactNode;
  label: string;
  action?: string;
  onAction?: () => void;
}) {
  return (
    <div className="flex h-full min-h-56 items-center justify-center gap-3 text-sm lc-dialog-muted">
      {icon}
      <span>{label}</span>
      {action ? (
        <button
          type="button"
          onClick={onAction}
          className="text-[var(--lc-color-text-primary)] underline"
        >
          {action}
        </button>
      ) : null}
    </div>
  );
}

export function sortBranchesForRepoPicker(
  branches: Branch[],
  defaultBranch: string,
): Branch[] {
  const normalizedDefaultBranch = defaultBranch.trim();

  return [...branches].sort((a, b) => {
    const aIsDefault = a.name === normalizedDefaultBranch;
    const bIsDefault = b.name === normalizedDefaultBranch;

    if (aIsDefault && !bIsDefault) {
      return -1;
    }

    if (!aIsDefault && bIsDefault) {
      return 1;
    }

    if (a.protected && !b.protected) {
      return -1;
    }

    if (!a.protected && b.protected) {
      return 1;
    }

    return a.name.localeCompare(b.name);
  });
}
