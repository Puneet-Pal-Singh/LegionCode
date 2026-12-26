import { useMemo, useSyncExternalStore } from "react";
import type { TeamSession } from "./TeamSession.js";
import { useTeamCatalog } from "./useTeamCatalog.js";
import type { TeamModel } from "./assignments.js";

const idle = () => undefined;
const subscribeIdle = () => idle;

export function useModelMentions(team: TeamSession | null, query: string) {
  const state = useSyncExternalStore(team?.subscribe ?? subscribeIdle, team?.snapshot ?? idle);
  const catalog = useTeamCatalog(team?.owner.client, state?.scope);
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const grouped = new Map<string, { token: string; model: TeamModel; accounts: number }>();
    for (const model of catalog.options) {
      if (!/^[\p{L}\p{N}][\p{L}\p{N}_.\/-]*$/u.test(model.modelId)) continue;
      const token = model.modelId + ":" + model.harness;
      const key = token.toLowerCase();
      const existing = grouped.get(key);
      if (existing) existing.accounts++;
      else grouped.set(key, { token, model, accounts: 1 });
    }
    return [...grouped.values()].filter(({ token, model }) =>
      [token, model.label].some(value => value.toLowerCase().includes(needle)))
      .sort((a, b) => Number(b.token.toLowerCase().startsWith(needle)) - Number(a.token.toLowerCase().startsWith(needle)))
      .slice(0, 20);
  }, [catalog.options, query]);
  return { rows, loading: catalog.loading && state?.status !== "offline",
    unavailable: state?.status === "offline" || catalog.failures.length > 0 };
}
