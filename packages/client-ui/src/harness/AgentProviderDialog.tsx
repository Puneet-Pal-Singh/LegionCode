import { ChevronRight, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ProviderIcon } from "../provider/ProviderIcon.js";

type Provider = { id: string; name: string; connected?: boolean; apiKey?: boolean };
const popular = [
  "opencode-go",
  "opencode",
  "opencode-zen",
  "openai",
  "github-copilot",
  "github-models",
  "anthropic",
  "google",
  "vercel",
  "openrouter",
  "cloudflare-ai-gateway",
  "cloudflare-workers-ai",
];

export function providerGroups(entries: readonly Provider[], search: string) {
  const connected: Provider[] = [];
  const suggested: Provider[] = [];
  const others: Provider[] = [];
  const providers = new Map(entries.map(entry => [entry.id, entry]));
  for (const entry of providers.values()) {
    const provider = entry.id === "opencode" ? { ...entry, name: "OpenCode Zen" } : entry;
    if (search && ![provider.id, provider.name, entry.name].some(value =>
      value.toLowerCase().includes(search))) continue;
    if (provider.connected) connected.push(provider);
    else if (popular.includes(provider.id)) suggested.push(provider);
    else others.push(provider);
  }
  const byName = (a: Provider, b: Provider) => a.name.localeCompare(b.name);
  return [
    { label: "Connected", items: connected.sort(byName) },
    { label: "Popular", items: suggested.sort((a, b) => popular.indexOf(a.id) - popular.indexOf(b.id)) },
    { label: "Other providers", items: others.sort(byName) },
  ].filter(group => group.items.length);
}

export function AgentProviderDialog({
  entries,
  initialProviderId,
  close,
  renderProvider,
  footer,
}: {
  entries: readonly Provider[];
  initialProviderId?: string;
  close(): void;
  renderProvider(id: string): ReactNode;
  footer?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState(initialProviderId);
  const search = query.trim().toLowerCase();
  const groups = providerGroups(entries, search);

  useEffect(() => {
    const node = dialog.current!;
    const trigger = document.activeElement;
    node.showModal();
    const form = node.querySelector(".lc-provider-choice");
    const field = form?.querySelector<HTMLElement>("input:enabled, select:enabled")
      ?? form?.querySelector<HTMLButtonElement>("button:enabled");
    (field ?? node.querySelector("input"))?.focus();
    form?.parentElement?.scrollIntoView({ block: "nearest" });
    return () => {
      node.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    };
  }, []);

  return (
    <dialog
      className="lc-provider-dialog lc-provider-glass"
      aria-labelledby={title}
      ref={dialog}
      onKeyDown={event => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        )
          close();
      }}
    >
      <header>
        <h2 id={title}>Providers</h2>
        <button type="button" aria-label="Close providers" onClick={close}>
          <X size={17} aria-hidden />
        </button>
      </header>
      {entries.some(entry => entry.apiKey) && <p>Connect your own API keys to use models with LegionCode.</p>}
      <label className="lc-provider-query">
        <Search size={16} aria-hidden />
        <input
          type="search"
          value={query}
          aria-label="Search providers"
          placeholder="Search providers"
          onChange={(e) => {
            setQuery(e.target.value);
            setExpanded(undefined);
          }}
        />
      </label>
      <div className="lc-provider-choices" key={search}>
        {!groups.length && <p role="status">No matching providers.</p>}
        {groups.map(({ label, items }) => (
          <section key={label} aria-label={label}>
            <h3>{label}</h3>
            {items.map(({ id, name, connected, apiKey }) => (
              <div key={id}>
                <button
                  className="lc-provider-row"
                  type="button"
                  aria-expanded={expanded === id}
                  onClick={(event) => {
                    const button = event.currentTarget;
                    setExpanded(expanded === id ? undefined : id);
                    if (expanded !== id)
                      requestAnimationFrame(() =>
                        button.parentElement?.scrollIntoView({ block: "nearest" }),
                      );
                  }}
                >
                  <ProviderIcon providerId={id} className="size-5!" />
                  <span>{name}</span>
                  {connected && apiKey && <small>API key</small>}
                  <ChevronRight size={14} aria-hidden />
                </button>
                {expanded === id && (
                  <div className="lc-provider-choice">{renderProvider(id)}</div>
                )}
              </div>
            ))}
          </section>
        ))}
      </div>
      {footer}
    </dialog>
  );
}
