import { useEffect, useRef, useState } from "react";
import { quoteAgentReply, type AppServerClient, type HandoffMessage } from "@legioncode/sdk";
import { ModelIdSchema, type HarnessStatusRequest } from "@repo/platform-protocol";
import type { ComposerHandoff } from "./composerHandoff.js";
import { HandoffPreview, useHandoffPreview } from "./HandoffPreview.js";
import { captureTarget, requiresFreeReview, routeKey, type TeamModel } from "./team/assignments.js";
import { containsCredential } from "./team/reviewSource.js";
import { useTeamCatalog } from "./team/useTeamCatalog.js";

type Result = { state: "waiting" | "stopped" | "failed" } | { state: "ready"; output: string };
type Props = {
  client: AppServerClient;
  scope: HarnessStatusRequest;
  project: string;
  source: ComposerHandoff;
  initialPrompt: string;
  history: readonly HandoffMessage[];
  back: () => void;
  close: () => void;
};

const instruction = "Review the supplied text independently. Report findings only. Do not use tools or change files.\n\n";
const previewClass = "max-h-56 overflow-auto whitespace-pre-wrap break-words lc-dialog-inset p-3 text-xs";

function describe(model: TeamModel) {
  return model.label + " · " + model.account + (model.model === model.modelId ? "" : " · " + model.modelId);
}

export function ParallelCloudReview({ client, scope, project, source, initialPrompt, history, back, close }: Props) {
  const catalog = useTeamCatalog(client, scope);
  const [keys, setKeys] = useState<string[]>([]);
  const [request, setRequest] = useState(initialPrompt);
  const preview = useHandoffPreview(history, instruction + request.trim(), "cloud");
  const { prepared } = preview;
  const sensitive = containsCredential(request, prepared.context) ||
    prepared.carried.some(message => containsCredential(message.text, ""));
  const selected = catalog.options.filter(model => keys.includes(routeKey(model)));
  const priceBlocked = requiresFreeReview(request) && selected.some(model => !model.publicFree);
  const valid = !priceBlocked && selected.length >= 2 && selected.length <= 4 && Boolean(request.trim()) &&
    !prepared.overLimit && !sensitive && Boolean(client.generateHarnessText);
  const [confirming, setConfirming] = useState(false);
  const [results, setResults] = useState<Record<string, Result>>();
  const [notice, setNotice] = useState("");
  const started = useRef(false);
  const pending = useRef(new Map<string, AbortController>());

  useEffect(() => {
    const controllers = pending.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    };
  }, []);

  function settle(key: string, result: Result) {
    if (!pending.current.delete(key)) return;
    setResults(current => ({ ...current, [key]: result }));
  }

  function start() {
    const generate = client.generateHarnessText;
    if (!generate || !valid || !confirming || started.current) return;
    started.current = true;
    setResults(Object.fromEntries(selected.map(model => [routeKey(model), { state: "waiting" }])));
    for (const model of selected) {
      const key = routeKey(model);
      const { instanceId, connectionId, modelId } = captureTarget(model);
      const controller = new AbortController();
      pending.current.set(key, controller);
      // The SDK validates each response against this exact workspace, account and model.
      void (async () => {
        try {
          const { output } = await generate({ ...scope, instanceId, connectionId, accountRevision: model.accountRevision, modelId: ModelIdSchema.parse(modelId),
            publicFree: model.publicFree, prompt: prepared.text }, controller.signal);
          settle(key, { state: "ready", output });
        } catch {
          settle(key, { state: "failed" });
        }
      })();
    }
  }

  if (results) {
    const replies = selected.flatMap(model => {
      const result = results[routeKey(model)];
      return result?.state === "ready" ? [quoteAgentReply(model.label, result.output)] : [];
    });
    const waiting = Object.values(results).some(result => result.state === "waiting");
    return <>
      <p>Closing discards these reviews and stops waiting. Providers may still process requests.</p>
      {selected.map(model => {
        const key = routeKey(model);
        const result = results[key];
        return <section key={key} className="grid min-w-0 gap-2">
          <strong className="break-words">{describe(model)}</strong>
          {result?.state === "waiting" && <div className="flex items-center justify-between">
            <span role="status">Waiting for review…</span>
            <button type="button" className="lc-dialog-button px-3 py-1.5" onClick={() => {
              pending.current.get(key)?.abort();
              settle(key, { state: "stopped" });
            }}>Stop waiting</button>
          </div>}
          {result?.state === "stopped" && <p role="status">Stopped waiting.</p>}
          {result?.state === "failed" && <p role="alert">No reply confirmed. The provider may have received the request.</p>}
          {result?.state === "ready" && <>
            <span role="status">Review complete</span>
            <pre tabIndex={0} className={previewClass}>{result.output}</pre>
          </>}
        </section>;
      })}
      {notice && <p role="alert">{notice}</p>}
      <button type="button" className="lc-dialog-primary px-3 py-1.5" disabled={waiting || !replies.length} onClick={() => {
        if (source.append(replies.join("\n\n"))) close();
        else setNotice("The original draft changed or the replies don't fit. Copy the text you need before closing.");
      }}>Insert completed reviews as quotes in local draft</button>
    </>;
  }

  if (confirming) return <>
    <strong>Confirm parallel reviews in {project}</strong>
    <ul>{selected.map(model => <li className="break-words" key={routeKey(model)}>{describe(model)}</li>)}</ul>
    <p>Each listed provider receives the full text below, including any selected history.
      Each account may be billed separately. No files or attachments will be sent.</p>
    <pre tabIndex={0} className={previewClass}>{prepared.text}</pre>
    <button type="button" className="lc-dialog-button px-3 py-1.5" onClick={() => setConfirming(false)}>Back to edit</button>
    <button type="button" className="lc-dialog-primary px-3 py-1.5" disabled={!valid} onClick={start}>
      Confirm sharing and charges · Send {selected.length} reviews
    </button>
  </>;

  return <>
    <button type="button" className="justify-self-start underline" onClick={back}>Back to cloud agents</button>
    <strong>Choose 2–4 models for independent, read-only text reviews</strong>
    {catalog.loading && <p role="status">Loading connected models…</p>}
    {catalog.failures.length > 0 && <p role="alert">Unavailable · {catalog.failures.join(", ")}</p>}
    {!catalog.loading && (catalog.failures.length > 0 || catalog.options.length < 2) && <div>
      {catalog.options.length < 2 && "Connect more models in Coding agents. "}
      <button type="button" className="underline" onClick={() => { setKeys([]); catalog.refresh(); }}>Refresh models</button>
    </div>}
    <div className="grid max-h-48 gap-2 overflow-y-auto">
      {catalog.options.map(model => {
        const key = routeKey(model);
        const checked = keys.includes(key);
        return <label key={key} className="flex items-center gap-2 break-words">
          <input type="checkbox" checked={checked} disabled={!checked && keys.length >= 4}
            onChange={() => setKeys(checked ? keys.filter(item => item !== key) : [...keys, key])} />
          {describe(model)}
        </label>;
      })}
    </div>
    <label className="grid gap-1">Review request
      <textarea rows={4} className="lc-dialog-control p-2" value={request}
        onChange={event => setRequest(event.target.value)} />
    </label>
    <HandoffPreview dialog {...preview} />
    {prepared.overLimit && <p role="alert">Shorten the request to fit the review instructions.</p>}
    {sensitive && <p role="alert">Remove possible credentials from the request or exclude the affected history.</p>}
    {priceBlocked && <p role="alert">Select only public free models for this review.</p>}
    <button type="button" className="lc-dialog-primary px-3 py-1.5" disabled={!valid} onClick={() => setConfirming(true)}>
      Review what will be shared
    </button>
  </>;
}
