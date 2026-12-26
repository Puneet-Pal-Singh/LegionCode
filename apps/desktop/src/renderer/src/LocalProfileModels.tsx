import { ArrowDown, ArrowUp, Plus, Star, X } from "lucide-react";
import { useState } from "react";
import {
  preferredModels,
  type CatalogModel,
  type LocalProfilePreferences,
} from "../../shared/local-provider-profile";

type Props = {
  catalog: CatalogModel[];
  error?: string | null;
  prefs: LocalProfilePreferences;
  save(changes: Partial<LocalProfilePreferences>): void;
};
function toggle(values: string[], id: string) {
  return values.includes(id) ? values.filter((v) => v !== id) : [...values, id];
}

export function LocalProfileModels({ catalog, prefs, save, error }: Props) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [custom, setCustom] = useState("");
  const models = preferredModels(catalog, prefs);
  const ids = models.map((model) => model.id);
  const enabled = models.filter((model) => !prefs.hidden.includes(model.id)).length;
  const matches = models.filter((m) =>
    (m.name + " " + m.id).toLowerCase().includes(query.trim().toLowerCase()),
  );
  function move(id: string, delta: number) {
    const from = ids.indexOf(id),
      to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    const order = [...ids];
    order.splice(to, 0, ...order.splice(from, 1));
    save({ order });
  }
  return (
    <details className="lc-agent-disclosure">
      <summary>Models <span>{error && !enabled ? "Unavailable" : `${enabled} enabled`}</span></summary>
      {error && <p role="alert" className="lp-feedback">{error}</p>}
      <p className="lp-description">
        Choose which models appear in the composer on this computer.
      </p>
      <div className="lp-toolbar">
        <input
          aria-label="Filter models"
          type="search"
          placeholder="Filter models"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <span className="lp-meta">{models.length} models</span>
        <button
          type="button"
          disabled={!models.length}
          onClick={() => save({ hidden: enabled ? ids : [] })}
        >
          {enabled ? "Disable all" : "Enable all"}
        </button>
        <button type="button" onClick={() => setAdding(!adding)}>
          <Plus size={14} />
          Custom model
        </button>
      </div>
      {adding && (
        <form
          className="lp-toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            const id = custom.trim();
            if (!id || ids.includes(id)) return;
            save({ custom: [...prefs.custom, id] });
            setAdding(false);
            setCustom("");
          }}
        >
          <input
            autoFocus
            aria-label="Custom model ID"
            placeholder="Model ID"
            maxLength={256}
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
          <button disabled={!custom.trim() || ids.includes(custom.trim())}>
            Add model
          </button>
        </form>
      )}
      <div className="lp-model-list">
        {matches.map((model) => (
          <div key={model.id} className="lp-model">
            <button
              type="button"
              aria-label={`Favorite ${model.name}`}
              aria-pressed={prefs.favorites.includes(model.id)}
              onClick={() =>
                save({ favorites: toggle(prefs.favorites, model.id) })
              }
            >
              <Star
                size={15}
                fill={
                  prefs.favorites.includes(model.id) ? "currentColor" : "none"
                }
              />
            </button>
            <span className="lp-model-name" title={model.id}>
              {model.name}
              <code>{model.id}</code>
            </span>
            {model.fast && <span className="lp-meta">Fast</span>}
            <button
              type="button"
              aria-label={`Move ${model.name} up`}
              disabled={model.id === ids[0]}
              onClick={() => move(model.id, -1)}
            >
              <ArrowUp size={14} />
            </button>
            <button
              type="button"
              aria-label={`Move ${model.name} down`}
              disabled={model.id === ids.at(-1)}
              onClick={() => move(model.id, 1)}
            >
              <ArrowDown size={14} />
            </button>
            {prefs.custom.includes(model.id) && (
              <button
                type="button"
                aria-label={`Remove ${model.id}`}
                onClick={() =>
                  save({
                    custom: prefs.custom.filter((id) => id !== model.id),
                    hidden: prefs.hidden.filter((id) => id !== model.id),
                    order: prefs.order.filter((id) => id !== model.id),
                    favorites: prefs.favorites.filter((id) => id !== model.id),
                  })
                }
              >
                <X size={14} />
              </button>
            )}
            <button
              type="button"
              className="lp-switch"
              role="switch"
              aria-label={`Show ${model.name}`}
              aria-checked={!prefs.hidden.includes(model.id)}
              onClick={() => save({ hidden: toggle(prefs.hidden, model.id) })}
            />
          </div>
        ))}
        {!matches.length && (
          <p className="lp-description">
            {query ? "No matching models." : "No models in this catalog."}
          </p>
        )}
      </div>
    </details>
  );
}
