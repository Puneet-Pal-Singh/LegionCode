import { useId, useState } from "react";
import { harnessLabels, PickerModal, useDevicePreferences, WorkspaceDialogFrame } from "@legioncode/client-ui";
import { prepareAgentHandoff, quoteAgentReply } from "@legioncode/sdk";
import type { LocalAgentTab } from "./useDesktopSidebarTabs";
import type { OpenLocalAgent } from "./DesktopRightPanel";
import { useDesktopPickerHarnesses } from "./useDesktopPickerHarnesses";

const control = "lc-dialog-control min-w-0 px-3 py-2";

export function TerminalHandoff({ agent, selection, lines, launch, close }: {
  agent: LocalAgentTab;
  selection: string;
  lines: readonly string[];
  launch: OpenLocalAgent;
  close: () => void;
}) {
  const title = useId();
  const { preferredHarness, handoffBudget } = useDevicePreferences();
  const agents = useDesktopPickerHarnesses(null, true, 0, launch)
    .filter(item => item.openTerminal)
    .sort((a, b) => Number(b.id === preferredHarness) - Number(a.id === preferredHarness));
  const [target, setTarget] = useState("");
  const [model, setModel] = useState("");
  const [text, setText] = useState(selection);
  const [choosing, setChoosing] = useState(!selection && lines.length > 0);
  const [request, setRequest] = useState("");
  const [error, setError] = useState("");
  const label = harnessLabels[agent.kind];
  const destination = agents.find(item => item.id === target);
  const prepared = prepareAgentHandoff([{ id: "selection", role: "assistant", agent: label, text }],
    request.trim(), { mode: "history", bytes: Number(handoffBudget), activity: false });
  const selectedModel = destination?.models?.find(item => item.id === model);

  return <PickerModal layer="dialog">
    <WorkspaceDialogFrame labelledBy={title} onClose={close}>
      <div className="grid min-h-0 gap-4 overflow-y-auto p-5 text-sm">
        <h2 id={title} className="text-lg font-semibold">Hand off from {label}</h2>
        {lines.length > 0 && <div className="grid min-w-0 gap-2">
          <button type="button" aria-expanded={choosing} className="justify-self-start underline"
            onClick={() => setChoosing(!choosing)}>{choosing ? "Hide visible lines" : "Choose visible lines"}</button>
          {choosing && <div className="max-h-44 overflow-auto lc-dialog-inset p-1">
            <p className="px-2 py-1 text-xs lc-dialog-muted">Select a line to add it below.</p>
            {lines.map((line, index) => <button key={index} type="button"
              className="block w-full whitespace-pre-wrap break-words rounded px-2 py-1 text-left font-mono text-xs hover:bg-[var(--lc-color-border-subtle)]"
              onClick={() => setText(current => current ? current + "\n" + line.trimEnd() : line.trim())}>{line}</button>)}
          </div>}
        </div>}
        <label className="grid gap-1">Selected text
          <textarea className={control} rows={4} placeholder="Paste or choose the text to share"
            value={text} onChange={e => setText(e.target.value)} />
        </label>
        <p className="text-xs lc-dialog-muted">Remove sensitive details before sharing. Only this selection will leave the terminal.</p>
        {agent.append && <button type="button" className="lc-dialog-button min-w-0 px-3 py-2 disabled:opacity-50" disabled={!text.trim() || text.length > 32_000}
          onClick={() => {
            if (agent.append?.(quoteAgentReply(label, text))) close();
            else setError("The original draft changed, is unavailable or would be too long. Copy the text to keep it.");
          }}>Insert selection in original chat</button>}
        {text.length > 32_000 && <p role="alert">Shorten the selection to 32,000 characters to insert it in chat.</p>}
        <label className="grid gap-1">Local agent
          <select value={target} className={control} onChange={e => { setTarget(e.target.value); setModel(""); setError(""); }}>
            <option value="">Choose an installed CLI</option>
            {agents.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        {destination && <>
          {Boolean(destination.models?.length) && <label className="grid gap-1">Model
            <select value={model} className={control} onChange={e => setModel(e.target.value)}>
              <option value="">Use configured default</option>
              {destination.models?.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>}
          <label className="grid gap-1">Next request
            <textarea className={control} rows={3} value={request} maxLength={32_000} onChange={e => setRequest(e.target.value)} />
          </label>
          {prepared.shortened > 0 && <p role="status">The selection has been shortened to fit your handoff budget.</p>}
          {!prepared.included && <p role="status">Leave room for the selection by shortening your request.</p>}
          <details open={prepared.shortened > 0}>
            <summary className="cursor-pointer">Preview handoff</summary>
            <pre className="lc-dialog-inset mt-2 p-3 max-h-40 overflow-auto whitespace-pre-wrap break-words text-xs">{prepared.text}</pre>
          </details>
          <button type="button" className="lc-dialog-primary min-w-0 px-3 py-2"
            disabled={!request.trim() || !prepared.included || Boolean(model && !selectedModel)}
            onClick={() => {
              const choice = selectedModel ? { harnessId: destination.id, modelId: selectedModel.id } : undefined;
              if (destination.openTerminal?.(choice, prepared.text, agent.append)) close();
              else setError("Check the selected model and available terminal tabs.");
            }}>Open {destination.label} with handoff</button>
        </>}
        {error && <p role="alert">{error}</p>}
      </div>
    </WorkspaceDialogFrame>
  </PickerModal>;
}
