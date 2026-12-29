import { useEffect, useMemo, useState } from "react";
import { HarnessSelection, harnessCatalog, type HarnessSelectionProps } from "@legioncode/client-ui";
import type { AppServerClient, HostedSessionWorkspaceContext } from "@legioncode/sdk";
import {
  HarnessAdmissionSelectionSchema,
  HarnessSelectionReadRequestSchema,
  type HarnessInstanceStatus,
  type HarnessSelectionResponse,
} from "@repo/platform-protocol";

type Target = { client: AppServerClient; context: HostedSessionWorkspaceContext | null };
type View = {
  picker?: HarnessSelectionProps;
  receipt?: HarnessSelectionResponse;
  instances?: HarnessInstanceStatus[];
  blocked?: string;
  notice?: string;
  failed?: boolean;
  nativeOnly?: boolean;
};

export function hostedLeadSelection(receipt: HarnessSelectionResponse) {
  return HarnessAdmissionSelectionSchema.parse({
    environmentId: receipt.environmentId,
    selectionRevision: receipt.revision,
    selection: receipt.selection,
  });
}

function ready(view: View) {
  const choice = view.receipt?.selection;
  return !choice || view.instances?.some(item => item.instanceId === choice.instanceId &&
    item.connectionId === choice.connectionId && item.harness === choice.harness && item.state === "ready");
}

export function useDesktopHostedLead(target?: Target) {
  const { sessionId, workspaceId, threadId, workspaceStatus, repository } = target?.context ?? {};
  const client = target?.client;
  const eligible = Boolean(repository && workspaceStatus === "active");
  const [refresh, retry] = useState(0);
  const owner = useMemo(() => client && eligible && workspaceId && sessionId
    ? { client, workspaceId, sessionId, threadId, refresh } : null,
  [client, eligible, workspaceId, sessionId, threadId, refresh]);
  const [state, set] = useState<{ owner: NonNullable<typeof owner>; view: View }>();
  useEffect(() => {
    if (!owner) return;
    let active = true;
    const { client, workspaceId, sessionId, threadId } = owner;
    const update = (patch: View) => {
      if (active) set(old => ({ owner, view: { ...(old?.owner === owner ? old.view : {}), ...patch } }));
    };
    const failure = { failed: true, blocked: "Could not confirm the saved agent." };
    void (async () => {
      const host = await client.initialize();
      if (!active) return;
      if (!threadId) {
        update({ notice: "Native only · Agent selection needs a hosted thread." });
        return;
      }
      if (host.environment !== "hosted" || !host.environmentId) {
        update(failure);
        return;
      }
      const scope = HarnessSelectionReadRequestSchema.parse({ workspaceId, sessionId, threadId, environmentId: host.environmentId });
      const confirm = async (request: () => Promise<HarnessSelectionResponse>) => {
        try {
          const saved = await request();
          if (saved.sessionId !== sessionId || saved.workspaceId !== workspaceId ||
              saved.environmentId !== scope.environmentId || saved.threadId !== threadId)
            throw new Error("The agent selection belongs to another task.");
          return saved;
        } catch (error) {
          update(failure);
          throw error;
        }
      };
      const picker: HarnessSelectionProps = {
        scope,
        client: {
          readHarnessSelection: async () => {
            update({ blocked: "Checking the next agent…" });
            return confirm(() => client.readHarnessSelection(scope));
          },
          getHarnessStatus: async placement => {
            const result = await client.getHarnessStatus(placement).catch(() => ({ instances: [] }));
            const instances = result.instances.filter(item => item.workspaceId === scope.workspaceId &&
              item.environmentId === scope.environmentId);
            update({ instances, notice: instances.some(item => item.state === "ready" && item.connectionId)
              ? undefined : "No agent host is ready for repository turns. Cloud drafts are separate." });
            return { instances };
          },
          getHarnessModels: client.getHarnessModels,
          selectHarness: async command => {
            update({ blocked: "Saving the next agent…" });
            return confirm(() => client.selectHarness(command));
          },
        },
        onSelectionChange: receipt => update({ receipt, blocked: undefined, failed: false }),
      };
      update({ picker, blocked: "Checking the next agent…" });
    })().catch(() => update(failure));
    return () => { active = false; };
  }, [owner]);

  const view: View = owner && state?.owner === owner ? state.view : owner ? { blocked: "Checking agent availability…" } : {};
  const { receipt, picker } = view;
  const selected = receipt?.selection;
  const blocked = view.blocked ?? (!ready(view) ? "Selected agent unavailable. Refresh agents or choose Native." : undefined);
  const capture = async (): Promise<HarnessSelectionResponse | undefined> => {
    if (blocked) throw new Error(blocked);
    if (!picker) return;
    if (!receipt || !owner) throw new Error("Confirm the next agent before sending.");
    const live = await owner.client.readHarnessSelection(picker.scope).catch(error => {
      retry(value => value + 1);
      throw error;
    });
    if (JSON.stringify(receipt) !== JSON.stringify(live)) {
      retry(value => value + 1);
      throw new Error("Review the updated agent before sending.");
    }
    if (selected) {
      const placement = { workspaceId: receipt.workspaceId, environmentId: receipt.environmentId };
      const { instances } = await picker.client.getHarnessStatus(placement);
      if (!ready({ receipt, instances })) throw new Error("Agent unavailable.");
      const models = await owner.client.getHarnessModels({ ...placement, instanceId: selected.instanceId, connectionId: selected.connectionId });
      if (models.workspaceId !== receipt.workspaceId || models.environmentId !== receipt.environmentId ||
          models.instanceId !== selected.instanceId || models.connectionId !== selected.connectionId ||
          models.availability !== "available" || !models.models.some(model => model.id === selected.modelId))
        throw new Error("Agent model unavailable.");
    }
    return receipt;
  };
  const control = owner && <div className="mb-2 text-xs text-zinc-400">
    {picker && <details className="space-y-2 [&_select]:max-w-full [&_select]:bg-zinc-900 [&_select]:p-1">
      <summary className="w-fit cursor-pointer rounded-full border border-white/15 px-3 py-1 hover:bg-white/5">
        Next turn · {selected ? (harnessCatalog.find(item => item.kind === selected.harness)?.label ?? selected.harness) +
          " · " + selected.modelId : receipt ? "Native" : "Check agent"}
      </summary>
      <HarnessSelection {...picker} />
      {view.notice && <p role="status">{view.notice}</p>}
      {selected && <p>The model picker below controls Native and separate Cloud drafts.</p>}
    </details>}
    {!picker && view.notice && <p role="status">{view.notice}</p>}
    {blocked && <p role="status">{blocked}</p>}
    {view.nativeOnly && <button type="button" className="underline" onClick={() => retry(value => value + 1)}>Refresh agents</button>}
    {view.failed && <div className="flex gap-3">
      <button type="button" className="underline" onClick={() => retry(value => value + 1)}>Refresh agents</button>
      {!selected && <button type="button" className="underline" onClick={() => set({ owner, view: {
        nativeOnly: true, notice: "Using Native in this view. Saved agent settings could not be checked.",
      } })}>Continue with Native</button>}
    </div>}
  </div>;
  return { control, blocked, selected, capture, receipt };
}
