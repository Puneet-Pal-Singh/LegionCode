import { containsTeamCredential } from "@repo/platform-protocol";
import { useEffect, useRef, useState } from "react";
import { quoteAgentReply, type HandoffMessage } from "@legioncode/sdk";
import { handoffStyles, HandoffPreview, useHandoffPreview } from "./HandoffPreview.js";
import type {
  HarnessKind, HarnessGenerateRequest, HarnessGenerateResponse, HarnessModelsRequest, HarnessModelsResponse,
} from "@repo/platform-protocol";
import { DraftRepositoryFile, type RepositoryReader } from "./DraftRepositoryFile.js";
import { useCloudAgentPreferences } from "../settings/cloudAgentPreferences.js";
import { useDevicePreference } from "../settings/devicePreferences.js";
import { requiresFreeReview } from "./team/assignments.js";

export interface DraftTarget {
  kind: HarnessKind;
  scope: HarnessModelsRequest;
  accountRevision: string;
  label: string;
  agent?: string;
  models: HarnessModelsResponse["models"];
}

type DraftState = { state: "idle" | "pending" | "error" | "stopped" } | { state: "complete"; output: string; history: HandoffMessage[] };

export function CloudAgentDraft({ dialog = false, target, generate, repositoryClient, onClose, initialPrompt = "", initialHistory = [], onBusy, onTransfer, onReturn }: {
  dialog?: boolean;
  initialPrompt?: string;
  initialHistory?: readonly HandoffMessage[];
  onTransfer?: (history: readonly HandoffMessage[], prompt: string) => void;
  onReturn?: (proposal: string) => boolean;
  onBusy?: (busy: boolean) => void;
  repositoryClient: Partial<RepositoryReader>;
  target: DraftTarget;
  generate: (request: HarnessGenerateRequest, signal?: AbortSignal) => Promise<HarnessGenerateResponse>;
  onClose?: () => void;
}) {
  const { listRepositories, getRepositoryContents, readHostedWorkspaceConfiguration } = repositoryClient;
  const styles = handoffStyles(dialog);
  const options = useCloudAgentPreferences(target.kind);
  const [selection, setSelection] = useState(() =>
    target.models.find(model => model.id === options?.model)?.id ?? "",
  );
  const [prompt, setPrompt] = useState(initialPrompt);
  const [draft, setDraft] = useState<DraftState>({ state: "idle" });
  const [history, setHistory] = useState(initialHistory);
  const [notice, setNotice] = useState("");
  const preview = useHandoffPreview(history, prompt.trim(), "cloud", options?.fresh ? "none" : undefined);
  const sensitive = containsTeamCredential(preview.prepared.text);
  const requireReview = useDevicePreference("reviewCloudDraft") || options?.review || preview.prepared.included > 0;
  const showFiles = useDevicePreference("cloudFilePicker");
  const [reviewing, setReviewing] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const model = target.models.find(({ id }) => id === selection);
  const busy = draft.state === "pending";
  const locked = busy || draft.state === "complete";
  const priceBlocked = requiresFreeReview(prompt) && !model?.publicFree;
  const valid = model && !priceBlocked && prompt.trim() && !preview.prepared.overLimit && !sensitive;

  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  function next(messages: readonly HandoffMessage[]) {
    setHistory(messages);
    setPrompt("");
    setNotice("");
    setDraft({ state: "idle" });
  }

  function stop() {
    pending.current?.abort();
    pending.current = null;
    setDraft({ state: "stopped" });
    onBusy?.(false);
  }

  async function send() {
    if (pending.current || !model || !valid || locked) return;
    if (requireReview && !reviewing) {
      setReviewing(true);
      return;
    }
    setReviewing(false);
    const controller = new AbortController();
    pending.current = controller;
    onBusy?.(true);
    setDraft({ state: "pending" });
    try {
      const result = await generate({ ...target.scope, accountRevision: target.accountRevision, modelId: model.id, publicFree: model.publicFree,
        prompt: preview.prepared.text }, controller.signal);
      if (controller.signal.aborted) return;
      const id = crypto.randomUUID();
      setDraft({ state: "complete", output: result.output, history: [
        ...preview.prepared.carried,
        { id: id + "/request", role: "user", text: prompt.trim() },
        { id: id + "/reply", role: "assistant", text: result.output, agent: target.agent ?? model.label },
      ] });
    } catch {
      if (!controller.signal.aborted) setDraft({ state: "error" });
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        onBusy?.(false);
      }
    }
  }

  return (
    <section className={"grid min-w-0 gap-3 p-4 " + (dialog ? styles.inset : "rounded-lg border ui-muted-divider")} aria-label="Cloud draft">
      <div className="flex items-center justify-between gap-2">
        <h4 className="min-w-0 break-words font-medium">Ask {target.label}</h4>
        {onClose && <button type="button" className={styles.button} onClick={onClose} disabled={busy}>Close</button>}
      </div>
      <p className={"text-xs " + styles.muted}>
        Each request runs in a fresh sandbox. Only the request and previewed history go to this account.
        Only include code you want to share with this provider. Usage may be billed to the selected account.
      </p>
      <label className="grid min-w-0 gap-1">
        Model
        <select value={selection} autoFocus disabled={locked || reviewing} className={styles.control + " min-w-0"}
          onChange={(event) => { setSelection(event.target.value); setDraft({ state: "idle" }); }}>
          <option value="">Choose a model</option>
          {target.models.map(({ id, label }) => (
            <option key={id} value={id}>{label === id ? id : label + " · " + id}</option>
          ))}
        </select>
      </label>
      <label className="grid min-w-0 gap-1">
        Request
        <textarea rows={5} maxLength={32_000} disabled={locked || reviewing} value={prompt}
          placeholder="Ask for a code example or paste a snippet for review"
          className={styles.control + " min-w-0 resize-y"}
          onChange={(event) => setPrompt(event.target.value)} />
      </label>
      {sensitive && <p role="alert">Remove possible credentials or reduce the shared history.</p>}
      {preview.prepared.overLimit && <p role="alert">Shorten your draft to 32,000 UTF-8 bytes before sending.</p>}
      {priceBlocked && <p role="alert">Select a public free model for this request.</p>}
      {!locked && !reviewing && showFiles && listRepositories && getRepositoryContents && (
        <DraftRepositoryFile dialog={dialog} workspaceId={target.scope.workspaceId}
          reader={{ listRepositories, getRepositoryContents, readHostedWorkspaceConfiguration }} disabled={busy}
          remaining={32_000 - prompt.length} onInsert={(source) => setPrompt((value) =>
            value.length + source.length <= 32_000 ? value + source : value)} />
      )}
      <HandoffPreview dialog={dialog} {...preview} disabled={locked || reviewing} />
      {reviewing && <div className="grid min-w-0 gap-2">
        <strong role="status">Review request for {target.label} · {model?.label}</strong>
        <pre tabIndex={0} className={styles.inset + " max-h-64 overflow-auto whitespace-pre-wrap break-words p-3 text-xs"}>{preview.prepared.text}</pre>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={styles.button} onClick={() => setReviewing(false)}>Back to edit</button>
          <button type="button" className={styles.primary} disabled={!valid} onClick={() => void send()}>Send to cloud agent</button>
        </div>
      </div>}
      {!locked && !reviewing && <div className="flex flex-wrap gap-2">
        <button type="button" className={styles.primary} disabled={!valid} onClick={() => void send()}>{requireReview ? "Review request" : "Generate draft"}</button>
        {onTransfer && <button type="button" className={styles.button}
          onClick={() => onTransfer(preview.prepared.carried, prompt)}>Change agent</button>}
      </div>}
      {busy && <button type="button" className={styles.button} onClick={stop}>Stop waiting</button>}
      {draft.state === "stopped" && <p role="status">Stopped waiting. The provider may still process this request.</p>}
      {busy && <p role="status">Starting the cloud agent and waiting for its reply. This can take a few minutes.</p>}
      {draft.state === "error" && <p role="alert">
        No reply was confirmed. Check the saved account and model before sending again. The provider may have received the request.
      </p>}
      {draft.state === "complete" && (
        <div className="grid min-w-0 gap-1">
          <p role="status">Draft from {model?.label}</p>
          <pre tabIndex={0} className={styles.inset + " max-h-96 overflow-auto whitespace-pre-wrap break-words p-3 text-xs"}>{draft.output}</pre>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={styles.button} onClick={() => next(draft.history)}>Follow up</button>
            {onTransfer && <button type="button" className={styles.button}
              onClick={() => onTransfer(draft.history, "")}>Hand off to another agent</button>}
            {onReturn && <button type="button" className={styles.button} onClick={() => {
              const label = target.agent ?? model?.label ?? "cloud agent";
              if (!onReturn(quoteAgentReply(label, draft.output))) {
                setNotice("The original draft changed, is unavailable or would be too long. Copy the reply to keep it.");
              }
            }}>Insert in chat</button>}
            <button type="button" className={styles.button} onClick={async () => {
              try { await navigator.clipboard.writeText(draft.output); setNotice("Reply copied."); }
              catch { setNotice("Select the reply above to copy it manually."); }
            }}>Copy reply</button>
            <button type="button" className={styles.button} onClick={() => next([])}>New request</button>
          </div>
          {notice && <p role="status">{notice}</p>}
        </div>
      )}
    </section>
  );
}
