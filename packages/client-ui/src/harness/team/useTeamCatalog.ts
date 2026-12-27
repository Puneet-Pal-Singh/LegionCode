import { useEffect, useState } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import type { HarnessStatusRequest } from "@repo/platform-protocol";
import { loadHarnessModels, matchesScope } from "../HarnessConnectionDetails.js";
import { harnessLabels } from "../HarnessConnectionSetup.js";
import { routeKey, type TeamModel } from "./assignments.js";

type Catalog = { options: TeamModel[]; failures: string[]; loading: boolean };
const pending: Catalog = { options: [], failures: [], loading: true };

export function useTeamCatalog(client?: AppServerClient, scope?: HarnessStatusRequest) {
  const [result, setCatalog] = useState<{ client: AppServerClient; scope: HarnessStatusRequest; data: Catalog }>();
  const catalog = result && result.client === client && result.scope === scope ? result.data : pending;
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (!client || !scope) return;
    let live = true;
    setCatalog(undefined);
    const publish = (data: Catalog) => { if (live) setCatalog({ client, scope, data }); };
    async function discover(client: AppServerClient, scope: HarnessStatusRequest) {
      const { instances } = await client.getHarnessStatus({
        workspaceId: scope.workspaceId, environmentId: scope.environmentId,
      });
      if (!live || instances.some(item => !matchesScope(scope, item))) throw new Error();
      const options = new Map<string, TeamModel>();
      const failures: string[] = [];
      const accounts = instances.filter(account => account.connectionId && account.accountLabel);
      let cursor = 0;
      async function load() {
        while (live && cursor < accounts.length) {
          const entry = accounts[cursor++];
          if (!entry?.connectionId || !entry.accountLabel) continue;
          const { connectionId, accountLabel, instanceId, harness } = entry;
          try {
            if (entry.state === "reauthentication_required") throw new Error();
            const result = await loadHarnessModels(client, { workspaceId: scope.workspaceId,
              environmentId: scope.environmentId, connectionId, instanceId });
            if (result.availability !== "available" || !result.models.length || !result.accountRevision) throw new Error();
            for (const model of result.models) {
              const option = { connectionId, instanceId, modelId: model.id, harness, model: model.label,
                accountRevision: result.accountRevision, publicFree: model.publicFree,
                canWrite: !model.publicFree && entry.state === "ready" && !!entry.runtimeVersion && !!entry.protocolVersion && entry.capabilities.approvals,
                account: accountLabel, label: (harnessLabels[harness] + " · " + model.label).slice(0, 120).trimEnd() };
              options.set(routeKey(option), option);
            }
          } catch {
            failures.push(harnessLabels[harness] + " · " + accountLabel);
          }
        }
      }
      await Promise.all([load(), load(), load()]);
      publish({ options: [...options.values()].sort((a, b) =>
        a.harness.localeCompare(b.harness) || a.account.localeCompare(b.account)), failures, loading: false });
    }
    void discover(client, scope).catch(() => {
      publish({ options: [], failures: ["Agent catalog"], loading: false });
    });
    return () => { live = false; };
  }, [client, scope, refresh]);
  return { ...catalog, refresh: () => setRefresh(n => n + 1) };
}
