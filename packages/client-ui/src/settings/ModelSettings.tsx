import { useEffect, useId, useState } from "react";
import { ChevronDown, ChevronRight, Cpu, ListFilter, MoreHorizontal, Plus, Search, Star } from "lucide-react";
import { isUsableCredential, type ProviderSettingsModel, type ProviderSettingsPort } from "../provider/ProviderSettingsPort.js";
import { ProviderIcon } from "../provider/ProviderIcon.js";
import { formatModelDisplayName } from "../provider/modelDisplayName.js";
import { useModelFavorites, toggleModelFavorite } from "../provider/modelFavorites.js";
import { getProviderModelUnavailableReason, isProviderModelAvailable } from "../provider/providerModelAvailability.js";
import { newestModelsFirst } from "../provider/modelOrder.js";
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
  const [showAll, setShowAll] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showFilters, setShowFilters] = useState(Boolean(initialProvider));
  const prefix = useId();
  const filterCount = [selected, capability, filter !== "All"].filter(Boolean).length;
  const search = query.trim().toLowerCase();
  const filtered = Boolean(search || capability || filter !== "All");

  const results = groups.map(({ providerId: id, displayName }) => {
    const visible = (model: string) => provider.visibleModelIds[id]?.has(model) ?? true;
    const all = provider.manageProviderModels[id];
    const models = (all ?? []).filter(isProviderModelAvailable);
    const matches = newestModelsFirst((all ?? []).filter(model => {
      if (capability && !capabilities[capability]?.(model)) return false;
      if (filter === "Favorites" && !isFavorite(id, model.id)) return false;
      if (filter === "Visible" && (!visible(model.id) || !isProviderModelAvailable(model))) return false;
      if (filter === "Hidden" && (visible(model.id) || !isProviderModelAvailable(model))) return false;
      return [displayName, id, model.id, model.name, formatModelDisplayName(model)].join(" ")
        .toLowerCase().includes(search);
    }));
    const loading = provider.loadingManageModelsForProviderIds[id] || provider.status === "loading";
    return { id, displayName, visible, models, matches, loading, hasInventory: Boolean(all?.length) };
  }).filter(group => group.matches.length || group.loading || !group.hasInventory || !filtered);
  const busy = Boolean(provider.visibilityUnavailableReason);

  return <div className="lc-connections lc-model-settings">
    <div className="lc-connection-heading">
      <div><h3>Manage models</h3>
        <p>Choose which models appear in the LegionCode picker.</p></div>
      <button type="button" className="lc-key-action" onClick={onProviders}>
        <Plus size={16} aria-hidden /> Connect provider
      </button>
    </div>
    {scope && <p className="lc-settings-note">{scope}</p>}
    {provider.visibilitySaveError && <p role="alert">{provider.visibilitySaveError}</p>}
    {provider.visibilityUnavailableReason && <p role="status">{provider.visibilityUnavailableReason}</p>}
    {!entries.length ? <div className="lc-catalog-empty">
      <Cpu size={24} />
      <h3>{provider.status === "loading" ? "Loading providers…" : "No models to manage yet"}</h3>
      <p>Connect a provider or unlock saved keys to browse its models.</p>
    </div> : <>
      <div className="lc-model-toolbar">
        <label className="lc-catalog-search"><Search size={16} aria-hidden />
          <input type="search" aria-label="Search models" placeholder="Search models or providers" value={query}
            onChange={e => { setQuery(e.target.value); setExpanded({}); }} />
        </label>
        <button type="button" className="lc-key-action" aria-expanded={showFilters} aria-controls={prefix + "-filters"}
          onClick={() => setShowFilters(open => !open)}>
          <ListFilter size={15} aria-hidden /> Filters{filterCount > 0 && " (" + filterCount + ")"}
        </button>
      </div>
      <div id={prefix + "-filters"} hidden={!showFilters}>
        <div className="lc-model-filters">
          <div className="lc-preference-select">
            <select aria-label="Filter by provider" value={selected} onChange={e => { setSource(e.target.value); setExpanded({}); }}>
              <option value="">All providers</option>
              {entries.map(entry => <option key={entry.providerId} value={entry.providerId}>{entry.displayName}</option>)}
            </select><ChevronDown size={14} />
          </div>
          <div className="lc-segmented" role="group" aria-label="Model visibility">
            {filters.map(value => <button type="button" key={value} aria-pressed={filter === value} onClick={() => { setFilter(value); setExpanded({}); }}>{value}</button>)}
          </div>
          <div className="lc-preference-select">
            <select aria-label="Filter by capability" value={capability} onChange={e => { setCapability(e.target.value); setExpanded({}); }}>
              <option value="">All capabilities</option>
              {Object.keys(capabilities).map(name => <option key={name}>{name}</option>)}
            </select><ChevronDown size={14} />
          </div>
        </div>
      </div>
      {!results.length && <p className="lc-settings-note">No models match these filters.</p>}
      {results.map(({ id, displayName, visible, models, matches, loading, hasInventory }) => {
        const count = models.filter(m => visible(m.id)).length;
        const targets = matches.filter(isProviderModelAvailable);
        const open = expanded[id] ?? (filtered || groups.length === 1 || provider.selectedProviderId === id);
        const listId = prefix + "-" + id;
        function changeVisibility(hide: boolean) {
          const ids = new Set(provider.visibleModelIds[id] ?? models.map(model => model.id));
          for (const model of targets) {
            if (hide) ids.delete(model.id);
            else ids.add(model.id);
          }
          provider.setProviderVisibleModels(id, [...ids]);
        }
        const limited = matches.length > 50 && !showAll.includes(id);
        return <section className="lc-model-group" key={id}>
          <div className="lc-model-heading">
            <button type="button" className="lc-model-disclosure" aria-expanded={open} aria-controls={listId}
              onClick={() => setExpanded(current => ({ ...current, [id]: !open }))}>
              <ProviderIcon providerId={id} />
              <span>{displayName}</span>
              <ChevronRight size={14} aria-hidden />
              {hasInventory && <small>{loading ? "Loading…" : count + " of " + models.length + " visible"}</small>}
            </button>
            {!hasInventory ? provider.status === "loading" ? <span>Loading…</span> :
              <ModelInventoryStatus id={id} load={provider.loadManageProviderModels} />
              : targets.length > 0 && !loading && <label className="lc-model-actions">
                <MoreHorizontal size={16} aria-hidden />
                <select aria-label={displayName + " model actions"} disabled={busy} value=""
                  onChange={e => changeVisibility(e.target.value === "hide")}>
                  <option value="" disabled>{displayName}</option>
                  <option value="show" disabled={targets.every(m => visible(m.id))}>
                    {filtered ? "Show matching models" : "Show all models"}
                  </option>
                  <option value="hide" disabled={targets.every(m => !visible(m.id))}>
                    {filtered ? "Hide matching models" : "Hide all models"}
                  </option>
                </select>
              </label>}
          </div>
          <div id={listId} hidden={!open}>
            {open && (limited ? matches.slice(0, 50) : matches).map(model => {
              const label = formatModelDisplayName(model);
              const favorite = isFavorite(id, model.id);
              const available = isProviderModelAvailable(model);
              return <div className="lc-catalog-row" key={model.id}>
                <div className="lc-connection-label">
                  <strong>{label}</strong>
                  {available && visible(model.id) && provider.selectedProviderId === id && provider.selectedModelId === model.id &&
                    <span>Selected</span>}
                  {!available && <small>{getProviderModelUnavailableReason(model)}</small>}
                  {available && model.id !== label && <small>{model.id}</small>}
                </div>
                {!!model.contextWindow && <span className="lc-settings-note" title="Context window">
                  {model.contextWindow.toLocaleString()} tokens
                </span>}
                <button type="button" className="lc-model-star" aria-label={"Favorite " + label + " from " + displayName}
                  aria-pressed={favorite} title={favorite ? "Remove from favorites" : "Favorite on this device"}
                  onClick={() => toggleModelFavorite(id, model.id)}>
                  <Star size={15} fill={favorite ? "currentColor" : "none"} />
                </button>
                <SettingsSwitch label={"Show " + label + " from " + displayName} checked={available && visible(model.id)}
                  disabled={!available || busy || loading} onCheckedChange={() => provider.toggleModelVisibility(id, model.id)} />
              </div>;
            })}
            {open && limited && <button type="button" className="lc-catalog-row" onClick={() => setShowAll(ids => [...ids, id])}>
              Show {matches.length - 50} more models</button>}
          </div>
        </section>;
      })}
    </>}
  </div>;
}
