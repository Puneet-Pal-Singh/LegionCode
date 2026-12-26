import type { HarnessKind, HarnessModelsResponse } from "@repo/platform-protocol";
import { SettingsSwitch } from "../settings/Switch.js";
import { updateCloudAgentPreferences, useCloudAgentPreferences } from "../settings/cloudAgentPreferences.js";
import { updateDevicePreferences, useDevicePreference } from "../settings/devicePreferences.js";
import { harnessLabels } from "./HarnessConnectionSetup.js";

export function CloudAgentOptions({ kind }: { kind: HarnessKind }) {
  const preferred = useDevicePreference("preferredHarness");
  const reviewAll = useDevicePreference("reviewCloudDraft");
  const options = useCloudAgentPreferences(kind);
  const first = "List " + harnessLabels[kind] + " first";
  return <>
    <div className="lc-agent-method">
      <div><h3>{first}</h3><p>Sets the preferred coding agent on this device.</p></div>
      <SettingsSwitch label={first} checked={preferred === kind}
        onCheckedChange={enabled => updateDevicePreferences({ preferredHarness: enabled ? kind : "none" })} />
    </div>
    <div className="lc-agent-method">
      <div><h3>Start without chat history</h3><p>You can include earlier messages in the draft.</p></div>
      <SettingsSwitch label="Start without chat history" checked={options?.fresh ?? false}
        onCheckedChange={fresh => updateCloudAgentPreferences(kind, { fresh })} />
    </div>
    <div className="lc-agent-method">
      <div><h3>Review before sending</h3>
        <p>{reviewAll ? "Required for all Cloud drafts in Handoffs." : "Check the model, request and included history before sending."}</p>
      </div>
      <SettingsSwitch label="Review before sending" disabled={reviewAll} checked={reviewAll || !!options?.review}
        onCheckedChange={review => updateCloudAgentPreferences(kind, { review })} />
    </div>
  </>;
}

export function CloudDraftModel({ kind, models }: {
  kind: HarnessKind;
  models: HarnessModelsResponse["models"];
}) {
  const saved = useCloudAgentPreferences(kind)?.model;
  const available = models.some(model => model.id === saved);
  return (
    <label className="lc-agent-method">
      <span>Default draft model
        {saved && !available && <small className="block">Saved model unavailable for this account.</small>}
      </span>
      <select className="lc-key-action" value={available ? saved : ""}
        onChange={event => updateCloudAgentPreferences(kind, { model: event.target.value || undefined })}>
        <option value="">Choose each time</option>
        {models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
      </select>
    </label>
  );
}
