import { useRef, useState } from "react";
import type {
  HarnessGenerateRequest, HarnessGenerateResponse, HarnessModelsRequest, HarnessModelsResponse,
} from "@repo/platform-protocol";
import { DraftRepositoryFile, type RepositoryReader } from "./DraftRepositoryFile.js";
import { harnessControlClass } from "./HarnessConnectionSetup.js";

export interface DraftTarget {
  scope: HarnessModelsRequest;
  label: string;
  models: HarnessModelsResponse["models"];
}

type DraftState = { state: "idle" | "pending" | "error" } | { state: "complete"; output: string };

export function CloudAgentDraft({ target, generate, repositoryClient, onClose, initialPrompt = "", onBusy }: {
  initialPrompt?: string;
  onBusy?: (busy: boolean) => void;
  repositoryClient: Partial<RepositoryReader>;
  target: DraftTarget;
  generate: (request: HarnessGenerateRequest) => Promise<HarnessGenerateResponse>;
  onClose?: () => void;
}) {
  const { listRepositories, getRepositoryContents } = repositoryClient;
  const [selection, setSelection] = useState("");
  const [prompt, setPrompt] = useState(initialPrompt);
  const [draft, setDraft] = useState<DraftState>({ state: "idle" });
  const pending = useRef(false);
  const model = target.models.find(({ id }) => id === selection);
  const busy = draft.state === "pending";

  async function send() {
    if (pending.current || !model || !prompt.trim() || prompt.length > 32_000) return;
    onBusy?.(true);
    pending.current = true;
    setDraft({ state: "pending" });
    try {
      const result = await generate({ ...target.scope, modelId: model.id, prompt: prompt.trim() });
      setDraft({ state: "complete", output: result.output });
    } catch {
      setDraft({ state: "error" });
    } finally {
      pending.current = false;
      onBusy?.(false);
    }
  }

  return (
    <section className="grid min-w-0 gap-3 rounded-lg border ui-muted-divider p-4" aria-label="Cloud draft">
      <div className="flex items-center justify-between gap-2">
        <h4 className="min-w-0 break-words font-medium">Ask {target.label}</h4>
        {onClose && <button type="button" className={harnessControlClass} onClick={onClose} disabled={busy}>Close</button>}
      </div>
      <p className="text-xs text-zinc-400">
        Each request starts in an empty sandbox without your repository or chat history.
        Only include code you want to share with this provider. Usage may be billed to the selected account.
      </p>
      <label className="grid min-w-0 gap-1">
        Model
        <select value={selection} autoFocus disabled={busy} className={harnessControlClass + " min-w-0"}
          onChange={(event) => { setSelection(event.target.value); setDraft({ state: "idle" }); }}>
          <option value="">Choose a model</option>
          {target.models.map(({ id, label }) => (
            <option key={id} value={id}>{label === id ? id : label + " · " + id}</option>
          ))}
        </select>
      </label>
      <label className="grid min-w-0 gap-1">
        Request
        <textarea rows={5} maxLength={32_000} disabled={busy} value={prompt}
          placeholder="Ask for a code example or paste a snippet for review"
          className={harnessControlClass + " min-w-0 resize-y"}
          onChange={(event) => setPrompt(event.target.value)} />
      </label>
      {prompt.length > 32_000 && <p role="alert">Shorten your draft to 32,000 characters before sending.</p>}
      {listRepositories && getRepositoryContents && (
        <DraftRepositoryFile reader={{ listRepositories, getRepositoryContents }} disabled={busy}
          remaining={32_000 - prompt.length} onInsert={(source) => setPrompt((value) =>
            value.length + source.length <= 32_000 ? value + source : value)} />
      )}
      <button type="button" className={harnessControlClass + " justify-self-start"}
        disabled={!model || !prompt.trim() || prompt.length > 32_000 || busy} onClick={() => void send()}>
        {busy ? "Generating…" : "Generate draft"}
      </button>
      {busy && <p role="status">Starting the cloud agent and waiting for its reply. This can take a few minutes.</p>}
      {draft.state === "error" && <p role="alert">
        No reply was confirmed. Check the saved account and model before sending again. The provider may have received the request.
      </p>}
      {draft.state === "complete" && (
        <div className="grid min-w-0 gap-1">
          <p role="status">Draft from {model?.label}</p>
          <pre tabIndex={0} className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border ui-muted-divider p-3 text-xs">{draft.output}</pre>
        </div>
      )}
    </section>
  );
}
