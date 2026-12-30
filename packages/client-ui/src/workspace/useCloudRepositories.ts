import { useCallback, useEffect, useRef, useState } from "react";
import { AppServerClientError, AppServerTransportError } from "@legioncode/sdk";
import type { AppServerClient, RepositoryReadRepository } from "@legioncode/sdk";

type List = AppServerClient["listRepositories"];
type Query = Parameters<List>[0];
type Page = {
  load: (page: number) => Promise<void>;
  scope: string | null;
  page: number;
  state: "loading" | "ready" | "error" | "denied" | "signed-out" | "restricted" | "limited";
  repos: RepositoryReadRepository[];
  hasMore: boolean;
};
const pageSize = 100;

function repositoryFailure(error: unknown): Exclude<Page["state"], "ready" | "loading"> {
  if (!(error instanceof AppServerClientError)) return "error";
  const server = error.serverError;
  const code = server && "operationCode" in server ? server.operationCode : undefined;
  if (code === "GITHUB_AUTHENTICATION_REQUIRED") return "denied";
  const status = server?.statusCode ?? (error.cause instanceof AppServerTransportError ? error.cause.statusCode : undefined);
  if (status === 429) return "limited";
  if (error.serverCode === "unauthorized" || status === 401) return "signed-out";
  if (error.serverCode === "forbidden" || status === 403) return "restricted";
  return "error";
}

const messages = {
  denied: "GitHub repository access is missing. Check Settings → Git & worktrees to restore or authorize access.",
  "signed-out": "Sign in to LegionCode again to load repositories.",
  limited: "GitHub’s rate limit has been reached. Try again later.",
  restricted: "Access was denied. Check project and organization restrictions.",
  error: "Couldn’t load GitHub repositories. Try again.",
  loading: null,
  ready: null,
};

export function useCloudRepositories(scope: string | null, list: List | undefined, { type, sort }: Query) {
  const request = useRef(0);
  const [result, setResult] = useState<Page>();
  const load = useCallback(async function load(page: number) {
    if (!list) return;
    const id = ++request.current;
    setResult(previous => ({
      load, scope, page, state: "loading", hasMore: false,
      repos: page > 1 && previous?.load === load ? previous.repos : [],
    }));
    try {
      const { repositories } = await list({ type, sort, page, perPage: pageSize });
      if (id !== request.current) return;
      setResult(previous => {
        if (!previous || previous.load !== load) return previous;
        const repos = new Map(previous.repos.map(repo => [repo.id, repo]));
        for (const repo of repositories) repos.set(repo.id, repo);
        return { ...previous, state: "ready", repos: [...repos.values()], hasMore: repositories.length === pageSize };
      });
    } catch (error) {
      if (id !== request.current) return;
      const state = repositoryFailure(error);
      setResult(previous => previous && previous.load === load
        ? { ...previous, state, repos: state === "error" || state === "limited" ? previous.repos : [] }
        : previous);
    }
  }, [scope, list, type, sort]);

  useEffect(() => {
    void load(1);
    return () => { request.current += 1; };
  }, [load]);

  // Hide stale account results synchronously, even before the cleanup runs.
  const current = result?.scope === scope && result.load === load ? result : undefined;
  return {
    repos: current?.repos ?? [],
    state: current?.state ?? "loading",
    errorMessage: messages[current?.state ?? "loading"],
    hasMore: current?.hasMore ?? false,
    loadMore: () => load((current?.page ?? 0) + 1),
    retry: () => load(current?.state === "error" || current?.state === "limited" ? current.page : 1),
  };
}
