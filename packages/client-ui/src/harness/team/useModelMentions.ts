import { useMemo, useSyncExternalStore } from "react";
import type { TeamSession } from "./TeamSession.js";
import { useTeamCatalog } from "./useTeamCatalog.js";
import { useTeamProfiles } from "./teamProfileStore.js";
import { resolveMention, type TeamModel } from "./assignments.js";

const idle = () => undefined;
const subscribeIdle = () => idle;

export function useModelMentions(team: TeamSession | null, query: string) {
  const state = useSyncExternalStore(team?.subscribe ?? subscribeIdle, team?.snapshot ?? idle);
  const catalog = useTeamCatalog(team?.owner.client, state?.scope);
  const profiles = useTeamProfiles();
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const grouped = new Map<string, { token: string; model: TeamModel; accounts: number }>();
    for (const { name } of profiles) {
      const matches = resolveMention(name, catalog.options, profiles);
      const first = matches[0];
      if (!first) continue;
      const model = { ...first, label: `@${name} · ${first.label} · ${first.modelId}` };
      grouped.set(name.toLowerCase(), { token: name, model, accounts: matches.length });
    }
    for (const model of catalog.options) {
      if (!/^[\p{L}\p{N}][\p{L}\p{N}_.\/-]*$/u.test(model.modelId)) continue;
      const token = model.modelId + ":" + model.harness;
      const key = token.toLowerCase();
      const existing = grouped.get(key);
      if (existing) existing.accounts++;
      else grouped.set(key, { token, model, accounts: 1 });
    }
    function rank(token: string, model: TeamModel) {
      const value = token.toLowerCase();
      if (value === needle) return 3;
      if (value.includes(":") && model.modelId.toLowerCase() === needle) return 2;
      return Number(value.startsWith(needle));
    }
    return [...grouped.values()].filter(({ token, model }) =>
      [token, model.label, model.harness, model.modelId].some(value => value.toLowerCase().includes(needle)))
      .sort((a, b) => rank(b.token, b.model) - rank(a.token, a.model))
      .slice(0, 20);
  }, [catalog.options, profiles, query]);
  return { rows, loading: catalog.loading && state?.status !== "offline",
    unavailable: state?.status === "offline" || catalog.failures.length > 0 };
}
