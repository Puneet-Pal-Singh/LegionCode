import { ChevronRight, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ProviderIcon } from "../provider/ProviderIcon.js";

type Provider = { id: string; name: string; connected?: boolean };
const popular = [
  "opencode-go",
  "opencode",
  "openai",
  "github-copilot",
  "github-models",
  "anthropic",
  "google",
  "vercel",
  "openrouter",
];

function providerGroups(entries: readonly Provider[]) {
  const remaining = new Map(entries.map((item) => [item.id, item]));
  const groups: { id: string; name: string; items: Provider[] }[] = [];
  const ordered = [
    ...popular,
    ...entries
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => p.id),
  ];
  for (const id of ordered) {
    const first = remaining.get(id);
    if (!first) continue;
    const items = [first];
    remaining.delete(id);
    const pair =
      id === "opencode-go"
        ? "opencode"
        : id === "github-copilot"
          ? "github-models"
          : undefined;
    if (pair && remaining.has(pair)) {
      items.push(remaining.get(pair)!);
      remaining.delete(pair);
    }
    groups.push({
      id,
      name: items
        .map((p) => (p.id === "opencode" ? "OpenCode Zen" : p.name))
        .join(" / "),
      items,
    });
  }
  return groups;
}

export function AgentProviderDialog({
  entries,
  close,
  renderProvider,
  footer,
}: {
  entries: readonly Provider[];
  close(): void;
  renderProvider(id: string): ReactNode;
  footer?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [expanded, setExpanded] = useState("");
  const search = query.trim().toLowerCase();
  const groups = providerGroups(entries);
  const visible = search
    ? groups.filter((group) =>
        [group.name, ...group.items.flatMap((p) => [p.id, p.name])].some(
          (text) => text.toLowerCase().includes(search),
        ),
      )
    : all
      ? groups
      : groups.slice(0, 7);

  useEffect(() => {
    const node = dialog.current!;
    const trigger = document.activeElement;
    node.showModal();
    node.querySelector("input")?.focus();
    return () => {
      node.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus();
    };
  }, []);

  return (
    <dialog
      className="lc-provider-dialog"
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
          <X size={18} aria-hidden />
        </button>
      </header>
      <label className="lc-provider-query">
        <Search size={16} aria-hidden />
        <input
          type="search"
          value={query}
          aria-label="Search providers"
          placeholder="Search providers"
          onChange={(e) => {
            setQuery(e.target.value);
            setExpanded("");
          }}
        />
      </label>
      <div className="lc-provider-choices" key={search + all}>
        {!visible.length && <p role="status">No matching providers.</p>}
        {visible.map((group) => (
          <div key={group.id}>
            <button
              type="button"
              aria-expanded={expanded === group.id}
              onClick={(event) => {
                setExpanded(expanded === group.id ? "" : group.id);
                const button = event.currentTarget;
                if (expanded !== group.id)
                  requestAnimationFrame(() =>
                    button.parentElement?.scrollIntoView({ block: "nearest" }),
                  );
              }}
            >
              <ChevronRight size={15} aria-hidden />
              <ProviderIcon providerId={group.id} />
              {group.name}
              {group.items.some((p) => p.connected) && (
                <small>Configured</small>
              )}
            </button>
            {expanded === group.id &&
              group.items.map((item) => (
                <div key={item.id} className="lc-provider-choice">
                  {group.items.length > 1 && (
                    <strong>
                      {item.id === "opencode" ? "OpenCode Zen" : item.name}
                    </strong>
                  )}
                  {renderProvider(item.id)}
                </div>
              ))}
          </div>
        ))}
      </div>
      {!search && groups.length > 7 && (
        <button
          className="lc-provider-more"
          type="button"
          onClick={() => {
            setAll(!all);
            setExpanded("");
          }}
        >
          {all
            ? "Show popular providers"
            : "View all providers (" + groups.length + ")"}
        </button>
      )}
      {footer}
    </dialog>
  );
}
