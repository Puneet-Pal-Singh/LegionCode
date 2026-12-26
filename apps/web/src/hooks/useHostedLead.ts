import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppServerClient, HostedSessionWorkspaceContext } from "@legioncode/sdk";
import {
  HarnessSelectionReadRequestSchema,
  type HarnessSelectionResponse,
  type HarnessAdmissionSelection,
} from "@repo/platform-protocol";
import type { HarnessSelectionProps } from "@legioncode/client-ui";

type Lead = {
  sessionId: string;
  picker?: HarnessSelectionProps;
  receipt?: HarnessSelectionResponse;
  blocked?: string;
  notice?: string;
  retry?: () => void;
  continueNative?: () => void;
  capture: () => Promise<HarnessAdmissionSelection | undefined>;
};
const native: Lead = { sessionId: "", capture: async () => undefined };
export const HostedLead = createContext<Lead>(native);

export function useHostedLead(sessionId: string) {
  const lead = useContext(HostedLead);
  return lead.sessionId === sessionId ? lead : native;
}

export function useRepositoryLead(
  client: AppServerClient | undefined,
  environmentId: string | null | undefined,
  context: HostedSessionWorkspaceContext | null,
  initializing: boolean,
): Lead {
  const { sessionId, workspaceId, threadId } = context ?? {};
  const [refresh, setRefresh] = useState(0);
  const eligible = Boolean(context?.repository && context.workspaceStatus === "active");
  const owner = useMemo(() => {
    const parsed = HarnessSelectionReadRequestSchema.safeParse({ sessionId, workspaceId, environmentId, threadId });
    return eligible && client && parsed.success ? { client, scope: parsed.data, refresh } : null;
  }, [eligible, client, environmentId, sessionId, threadId, workspaceId, refresh]);
  const committed = useRef<typeof owner>(null);
  useLayoutEffect(() => {
    committed.current = owner;
    return () => { committed.current = null; };
  }, [owner]);
  const [nativeOwner, chooseNative] = useState<typeof owner>(null);
  const [view, show] = useState<{
    owner: NonNullable<typeof owner>;
    receipt?: HarnessSelectionResponse;
    blocked?: string;
    notice?: string;
    failed?: boolean;
  }>();
  const binding = useMemo(() => {
    if (!owner) return;
    const { scope, client } = owner;
    const placement = { workspaceId: scope.workspaceId, environmentId: scope.environmentId };
    let generation = 0;
    let current: HarnessSelectionResponse | undefined;
    const sync = async (request: () => Promise<HarnessSelectionResponse>) => {
      if (committed.current !== owner) throw new Error("The conversation changed.");
      const operation = ++generation;
      show(previous => ({ owner, notice: previous?.owner === owner ? previous.notice : undefined, receipt: current, blocked: "Checking the next turn’s agent…" }));
      try {
        const receipt = await request();
        if (receipt.sessionId !== scope.sessionId || receipt.threadId !== scope.threadId ||
            receipt.workspaceId !== scope.workspaceId || receipt.environmentId !== scope.environmentId ||
            (current && receipt.revision < current.revision)) throw new Error("Agent selection changed.");
        const selected = receipt.selection;
        let blocked: string | undefined;
        if (selected) {
          blocked = "The selected agent or model is unavailable. Refresh agents or choose Native.";
          try {
            const { instances } = await client.getHarnessStatus(placement);
            const ready = instances.some(item => item.workspaceId === scope.workspaceId &&
              item.environmentId === scope.environmentId && item.harness === selected.harness &&
              item.instanceId === selected.instanceId && item.connectionId === selected.connectionId && item.state === "ready");
            if (ready) {
              const models = await client.getHarnessModels({ ...placement, instanceId: selected.instanceId, connectionId: selected.connectionId });
              if (models.workspaceId === scope.workspaceId && models.environmentId === scope.environmentId &&
                  models.instanceId === selected.instanceId && models.connectionId === selected.connectionId &&
                  models.availability === "available" && models.models.some(model => model.id === selected.modelId)) blocked = undefined;
            }
          } catch { /* Keep the saved choice visible and allow switching back to Native. */ }
        }
        if (committed.current !== owner || operation !== generation) throw new Error("The agent selection changed.");
        current = receipt;
        show(previous => ({ owner, receipt, blocked, notice: previous?.owner === owner ? previous.notice : undefined }));
        return { receipt, blocked };
      } catch (error) {
        if (committed.current === owner && operation === generation) show({ owner, receipt: current, failed: true, blocked: "Could not confirm the saved agent. Refresh before sending." });
        throw error;
      }
    };
    const read = () => sync(() => client.readHarnessSelection(scope));
    const picker: HarnessSelectionProps = {
      scope,
      client: {
        readHarnessSelection: async () => (await read()).receipt,
        selectHarness: async input => (await sync(() => client.selectHarness(input))).receipt,
        getHarnessModels: client.getHarnessModels,
        getHarnessStatus: async () => {
          const status = await client.getHarnessStatus(placement).catch(() => ({ instances: [] }));
          const ready = status.instances.some(item => item.workspaceId === scope.workspaceId &&
            item.environmentId === scope.environmentId && item.state === "ready" && item.connectionId);
          show(previous => previous?.owner === owner ? { ...previous,
            notice: ready ? undefined : "No agent host is ready for repository turns. Cloud drafts are separate." } : previous);
          return status;
        },
      },
    };
    return { read, picker, initialize: () => generation === 0 ? read() : undefined };
  }, [owner]);
  useEffect(() => {
    void binding?.initialize()?.catch(() => undefined);
  }, [binding]);
  if (!sessionId || !context?.repository || context.workspaceStatus !== "active") return native;
  if (!binding || !owner) return { ...native, sessionId,
    blocked: initializing ? "Checking agent availability…" : undefined,
    notice: initializing ? undefined : "Native only · Agent selection needs a hosted thread." };
  if (nativeOwner === owner) return { ...native, sessionId,
    retry: () => setRefresh(value => value + 1),
    notice: "Using Native in this view. Saved agent settings could not be checked." };
  const state = view?.owner === owner ? view : undefined;
  const receipt = state?.receipt;
  const blocked = state ? state.blocked : "Checking the next turn’s agent…";
  return {
    continueNative: state?.failed && !receipt?.selection ? () => chooseNative(owner) : undefined,
    sessionId, receipt, blocked, notice: state?.notice, picker: binding.picker,
    retry: () => setRefresh(value => value + 1),
    capture: async () => {
      if (blocked || !receipt) throw new Error(blocked ?? "Check the selected agent.");
      const live = await binding.read();
      if (live.blocked) throw new Error(live.blocked);
      if (live.receipt.revision !== receipt.revision || JSON.stringify(live.receipt.selection) !== JSON.stringify(receipt.selection))
        throw new Error("The next agent changed. Review the selection before sending.");
      return { environmentId: receipt.environmentId, selectionRevision: receipt.revision, selection: receipt.selection };
    },
  };
}
