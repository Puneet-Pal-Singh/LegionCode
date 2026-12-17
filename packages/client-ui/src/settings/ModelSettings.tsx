import { useEffect, useState } from "react";
import { ChevronDown, Cpu, Search, Star } from "lucide-react";
import { isUsableCredential, type ProviderSettingsModel, type ProviderSettingsPort } from "../provider/ProviderSettingsPort.js";
import { ProviderIcon } from "../provider/ProviderIcon.js";
import { formatModelDisplayName } from "../provider/modelDisplayName.js";
import { useModelFavorites, toggleModelFavorite } from "../provider/modelFavorites.js";
import { getProviderModelUnavailableReason, isProviderModelAvailable } from "../provider/providerModelAvailability.js";
import { SettingsSwitch } from "./Switch.js";

const capabilities: Record<string, (model: ProviderSettingsModel) => boolean> = {
  "Tool calling": model => Boolean(model.capabilities?.supportsTools),
  "Image input": model => Boolean(model.capabilities?.supportsVision ?? model.inputModalities?.image),
  Reasoning: model => Boolean(model.capabilities?.supportsReasoning ?? model.capabilities?.reasoningEfforts?.length),
  "Structured output": model => Boolean(model.capabilities?.supportsStructuredOutputs),
};
const filters = ["All", "Visible", "Hidden", "Favorites"] as const;

// A missing list can reappear after a runtime restart or a credential change.
// Bind the request to the mounted provider and ignore replies from its old scope.
function ModelInventoryStatus({ id, load }: {
  id: string;
  load: ProviderSettingsPort["loadManageProviderModels"];
}) {
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<"loading" | "empty" | "failed">("loading");
  useEffect(() => {
    let active = true;
    setStatus("loading");
    async function discover() {
      try {
        const models = await load(id, 150);
        if (active && !models.length) setStatus("empty");
      } catch {
        if (active) setStatus("failed");
      }
    }
    void discover();
    return () => { active = false; };
  }, [id, load, attempt]);
  if (status === "failed") return <>
    <span role="alert">Couldn’t load models.</span>
    <button type="button" className="lc-key-action" onClick={() => setAttempt(value => value + 1)}>Retry</button>
  </>;
  return <span role="status">{status === "empty" ? "No models available." : "Loading…"}</span>;
}

export function ModelSettings({ provider, initialProvider, isVisible, onProviders, scope }: {
  provider: ProviderSettingsPort;
  initialProvider?: string;
  isVisible: (id: string) => boolean;
  onProviders: () => void;
  scope?: string;
}) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState(initialProvider ?? "");
  const [capability, setCapability] = useState("");
  const [filter, setFilter] = useState<typeof filters[number]>("All");
  const isFavorite = useModelFavorites();
  const connected = new Set(provider.credentials.filter(isUsableCredential).map(c => c.providerId));
  const entries = provider.catalog.filter(e => isVisible(e.providerId) && connected.has(e.providerId));
  const selected = entries.some(e => e.providerId === source) ? source : "";
  const groups = entries.filter(e => !selected || e.providerId === selected);
  const [expanded, setExpanded] = useState<string[]>([]);
  const filtered = Boolean(query.trim() || capability || filter !== "All");

  const results = groups.map(({ providerId: id, displayName }) => {
    const visible = (model: string) => provider.visibleModelIds[id]?.has(model) ?? true;
    const all = provider.manageProviderModels[id];
    const models = (all ?? []).filter(isProviderModelAvailable);
    const matches = (all ?? []).filter(model => {
      if (capability && !capabilities[capability]?.(model)) return false;
      if (filter === "Favorites" && !isFavorite(id, model.id)) return false;
      if (filter === "Visible" && (!visible(model.id) || !isProviderModelAvailable(model))) return false;
      if (filter === "Hidden" && (visible(model.id) || !isProviderModelAvailable(model))) return false;
      return [displayName, id, model.id, model.name, formatModelDisplayName(model)].join(" ")
        .toLowerCase().includes(query.trim().toLowerCase());
    }).sort((a, b) => a.name.localeCompare(b.name));
    const loading = provider.loadingManageModelsForProviderIds[id] || provider.status === "loading";
    return { id, displayName, visible, models, matches, loading, hasInventory: Boolean(all?.length) };
  }).filter(group => group.matches.length || group.loading || !group.hasInventory || !filtered);
  const busy = Boolean(provider.visibilityUnavailableReason);

  return <div className="lc-connections">
    <div className="lc-connection-heading">
      <div><h3>Composer models</h3>
        <p>Choose which models appear under LegionCode. Star favorites for quick access on this device.</p></div>
      <button type="button" className="lc-key-action" onClick={onProviders}>Providers</button>
    </div>
    {scope && <p className="lc-settings-note">{scope}</p>}
    {provider.visibilitySaveError && <p role="alert">{provider.visibilitySaveError}</p>}
    {provider.visibilityUnavailableReason && <p role="status">{provider.visibilityUnavailableReason}</p>}
    {!entries.length ? <div className="lc-catalog-empty">
      <Cpu size={24} />
      <h3>{provider.status === "loading" ? "Loading providers…" : "No models to manage yet"}</h3>
      <p>Connect a provider or unlock saved keys to browse its models.</p>
      <button type="button" className="lc-key-action" onClick={onProviders}>Browse providers</button>
    </div> : <>
      <div className="lc-model-filters">
        <label className="lc-catalog-search"><Search size={16} />
          <input type="search" aria-label="Search models" placeholder="Search by name, ID or provider" value={query} onChange={e => setQuery(e.target.value)} />
        </label>
        <div className="lc-preference-select">
          <select aria-label="Filter by provider" value={selected} onChange={e => setSource(e.target.value)}>
            <option value="">All providers</option>
            {entries.map(entry => <option key={entry.providerId} value={entry.providerId}>{entry.displayName}</option>)}
          </select><ChevronDown size={14} />
        </div>
      </div>
      <div className="lc-model-filters">
        <div className="lc-segmented" role="group" aria-label="Model visibility">
          {filters.map(value => <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{value}</button>)}
        </div>
        <div className="lc-preference-select">
          <select aria-label="Filter by capability" value={capability} onChange={e => setCapability(e.target.value)}>
            <option value="">All capabilities</option>
            {Object.keys(capabilities).map(name => <option key={name}>{name}</option>)}
          </select><ChevronDown size={14} />
        </div>
      </div>
      {!results.length && <p className="lc-settings-note">No models match these filters.</p>}
      {results.map(({ id, displayName, visible, models, matches, loading, hasInventory }) => {
        const count = models.filter(m => visible(m.id)).length;
        const targets = matches.filter(isProviderModelAvailable);
        const hide = targets.every(model => visible(model.id));
        const action = (hide ? "Hide" : "Show") + (filtered ? " matching" : " all");
        function changeVisibility() {
          const ids = new Set(provider.visibleModelIds[id] ?? models.map(model => model.id));
          for (const model of targets) {
            if (hide) ids.delete(model.id);
            else ids.add(model.id);
          }
          provider.setProviderVisibleModels(id, [...ids]);
        }
        const limited = matches.length > 50 && !expanded.includes(id);
        return <section className="lc-preference-rows" key={id}>
          <div className="lc-catalog-row lc-catalog-header">
            <ProviderIcon providerId={id} />
            <div className="lc-connection-label"><strong>{displayName}</strong>
              {hasInventory && <span>{loading ? "Loading…" : count + " of " + models.length + " visible"}</span>}</div>
            {!hasInventory ? provider.status === "loading" ? <span>Loading…</span> :
              <ModelInventoryStatus id={id} load={provider.loadManageProviderModels} />
              : targets.length > 0 && !loading && <button type="button" className="lc-key-action" disabled={busy}
                aria-label={action + " " + displayName + " models"} onClick={changeVisibility}>
                {action}
              </button>}
          </div>
          {(limited ? matches.slice(0, 50) : matches).map(model => {
            const label = formatModelDisplayName(model);
            const favorite = isFavorite(id, model.id);
            const available = isProviderModelAvailable(model);
            return <div className="lc-catalog-row" key={model.id}>
              <button type="button" className="lc-model-star" aria-label={"Favorite " + label + " from " + displayName}
                aria-pressed={favorite} onClick={() => toggleModelFavorite(id, model.id)}>
                <Star size={15} fill={favorite ? "currentColor" : "none"} />
              </button>
              <div className="lc-connection-label"><strong>{label}</strong>
                <small>{available ? model.id : getProviderModelUnavailableReason(model)}</small></div>
              {model.contextWindow && <span className="lc-settings-note" title="Context window">
                {model.contextWindow.toLocaleString()} tokens
              </span>}
              {available && visible(model.id) && provider.selectedProviderId === id && provider.selectedModelId === model.id && <span className="lc-source-tag">Selected</span>}
              <SettingsSwitch label={"Show " + label + " from " + displayName} checked={available && visible(model.id)}
                disabled={!available || busy || loading} onCheckedChange={() => provider.toggleModelVisibility(id, model.id)} />
            </div>;
          })}
          {limited && <button type="button" className="lc-catalog-row" onClick={() => setExpanded(ids => [...ids, id])}>
            Show {matches.length - 50} more models</button>}
        </section>;
      })}
    </>}
  </div>;
}
