import { harnessLabels } from "@legioncode/client-ui";
import { selectionKey } from "./useDesktopAgentModels";
import type { useDesktopHarnessSelection } from "./useDesktopHarnessSelection";

interface Props {
  agent: ReturnType<typeof useDesktopHarnessSelection>;
  disabled: boolean;
  unavailableReason?: string;
  onManageAgents?: () => void;
}

export function DesktopAgentPicker({ agent, disabled, unavailableReason, onManageAgents }: Props) {
  const saved = agent.selection?.selection ?? null;
  const key = selectionKey(saved);
  const locked = disabled || agent.changing || agent.state === "loading";
  const status = agent.changing ? "Saving agent…" : unavailableReason ?? agent.catalogError;
  return (
    <section aria-label="Agent for the next turn" className="mb-2 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
      {agent.state === "ready" && (
        <label className="flex min-w-0 items-center gap-2">
          <span className="shrink-0">Next turn</span>
          <select className="min-w-0 max-w-full truncate rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-zinc-200"
            value={key} disabled={locked}
            onChange={event => {
              const value = event.currentTarget.value;
              if (value === "native") return void agent.select(null);
              const choice = agent.choices.find(item => selectionKey(item.selection) === value);
              if (choice) void agent.select(choice.selection);
            }}>
            <option value="native">LegionCode Native</option>
            {saved && !agent.choices.some(item => selectionKey(item.selection) === key) && (
              <option disabled value={key}>{harnessLabels[saved.harness]} · {saved.modelId}</option>
            )}
            {agent.accounts.map(({ instance, label, reason, choices }) => reason
              ? <option key={instance.instanceId} disabled>{label} · {reason}</option>
              : choices.map(choice => (
                <option key={selectionKey(choice.selection)} value={selectionKey(choice.selection)}>
                  {choice.label}
                </option>
              )))}
            {agent.discovering && <option disabled>Checking local agents…</option>}
            {!agent.discovering && !agent.catalogError && !agent.accounts.length &&
              <option disabled>No connected local agents</option>}
          </select>
        </label>
      )}
      <button type="button" className="hover:underline" disabled={locked} onClick={agent.refresh}>Refresh agents</button>
      {onManageAgents && <button type="button" className="hover:underline" onClick={onManageAgents}>Coding agents</button>}
      {status && <span role="status">{status}</span>}
      {agent.changeError && <span role="alert">{agent.changeError}</span>}
    </section>
  );
}
