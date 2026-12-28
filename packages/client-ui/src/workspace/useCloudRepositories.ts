import { useCallback, useEffect, useRef, useState } from "react";
import { AppServerClientError, AppServerTransportError } from "@legioncode/sdk";
import type { AppServerClient, RepositoryReadRepository } from "@legioncode/sdk";

type List = AppServerClient["listRepositories"];
type Query = Parameters<List>[0];
type Page = {
  load: (page: number) => Promise<void>;
  scope: string | null;
  page: number;
  state: "loading" | "ready" | "error" | "denied";
  repos: RepositoryReadRepository[];
  hasMore: boolean;
};
const pageSize = 100;

function repositoryFailure(error: unknown): "error" | "denied" {
  if (!(error instanceof AppServerClientError)) return "error";
  if (error.serverCode === "unauthorized" || error.serverCode === "forbidden") return "denied";
  const status = error.cause instanceof AppServerTransportError ? error.cause.statusCode : undefined;
  return status === 401 || status === 403 ? "denied" : "error";
}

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
        ? { ...previous, state, repos: state === "denied" ? [] : previous.repos }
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
    hasMore: current?.hasMore ?? false,
    loadMore: () => load((current?.page ?? 0) + 1),
    retry: () => load(current?.state === "error" ? current.page : 1),
  };
}
