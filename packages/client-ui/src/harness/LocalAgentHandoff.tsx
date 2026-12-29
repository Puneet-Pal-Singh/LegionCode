import { containsTeamCredential } from "@repo/platform-protocol";
import { useContext, useId, useImperativeHandle, useState, type Ref } from "react";
import type { HandoffMessage } from "@legioncode/sdk";
import type { ModelPickerHarness, PickerHarnessChoice } from "../provider/ModelPickerPopover.js";
import { PickerModal } from "../workspace/PickerModal.js";
import { WorkspaceDialogFrame } from "../workspace/WorkspaceDialogFrame.js";
import { ComposerSnapshot } from "./composerHandoff.js";
import { HandoffHistory } from "./handoffHistory.js";
import { HandoffPreview, useHandoffPreview } from "./HandoffPreview.js";

interface LocalTransfer {
  agent: ModelPickerHarness;
  choice?: PickerHarnessChoice;
  text: string;
  history: readonly HandoffMessage[];
  append?: (proposal: string) => boolean;
}

export function useLocalAgentHandoff() {
  const snapshot = useContext(ComposerSnapshot);
  const history = useContext(HandoffHistory);
  const [transfer, setTransfer] = useState<LocalTransfer>();
  return {
    open(agent: ModelPickerHarness, choice?: PickerHarnessChoice) {
      const source = snapshot();
      setTransfer({ agent, choice, text: source?.text ?? "", history: history(), append: source?.append });
    },
    dialog: transfer && <LocalAgentHandoff {...transfer} close={() => setTransfer(undefined)} />,
  };
}

export function LocalAgentButton({ agent, choice, disabled, review }: {
  review?: Ref<() => void>;
  agent: ModelPickerHarness;
  choice?: PickerHarnessChoice;
  disabled: boolean;
}) {
  const handoff = useLocalAgentHandoff();
  function open() {
    if (!disabled) handoff.open(agent, choice);
  }
  useImperativeHandle(review, () => open);
  return <>
    <button type="button" className="underline" disabled={disabled} aria-haspopup="dialog"
      onClick={open}>Hand off to {agent.label}</button>
    {handoff.dialog}
  </>;
}

function LocalAgentHandoff({ agent, choice, text, history, append, close }: LocalTransfer & { close: () => void }) {
  const title = useId();
  const [prompt, setPrompt] = useState(text);
  const [error, setError] = useState(false);
  const preview = useHandoffPreview(history, prompt.trim());
  const sensitive = containsTeamCredential(preview.prepared.text);
  const draft = preview.prepared.text.trimEnd();
  const empty = !prompt.trim() && !preview.prepared.included;

  function launch(value?: string) {
    if (value && (sensitive || preview.prepared.overLimit)) return;
    if (agent.openTerminal?.(choice, value, append)) close();
    else setError(true);
  }

  return <PickerModal layer="dialog">
    <WorkspaceDialogFrame labelledBy={title} onClose={close}>
      <div className="grid min-h-0 gap-4 overflow-y-auto p-5 text-sm">
        <h2 className="text-lg font-semibold" id={title}>Open {agent.label} locally</h2>
        {choice && <span className="break-words text-xs lc-dialog-muted">{choice.modelId} {choice.effort}</span>}
        <p className="lc-dialog-muted">The CLI runs in this project with its own account and permissions.
          Review the text here, then insert it at the CLI prompt when ready.</p>
        <label className="grid gap-1">Request
          <textarea className="lc-dialog-control min-w-0 resize-y p-2" rows={5}
            autoFocus value={prompt} maxLength={32_000} placeholder="What should this agent do next?"
            onChange={event => setPrompt(event.target.value)} />
        </label>
        <HandoffPreview dialog {...preview} />
        {sensitive && <p role="alert">Remove possible credentials or reduce the shared history.</p>}
        {preview.prepared.overLimit && <p role="alert">Shorten your request to 32,000 UTF-8 bytes.</p>}
        {error && <p role="alert">Check the model, project access and available terminal tabs.</p>}
        <div className="flex flex-wrap gap-2">
          {!empty && <button type="button" className="lc-dialog-primary px-3 py-1.5" disabled={!prompt.trim() || sensitive || preview.prepared.overLimit}
            onClick={() => launch(draft)}>Open with handoff</button>}
          <button type="button" className="lc-dialog-button px-3 py-1.5" onClick={() => launch()}>Open empty terminal</button>
        </div>
      </div>
    </WorkspaceDialogFrame>
  </PickerModal>;
}
