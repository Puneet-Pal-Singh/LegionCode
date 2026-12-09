import { MousePointer2, X } from "lucide-react";
import { useRef, useState } from "react";
import type { BrowserRegion, BrowserStyles } from "../../shared/browser-annotation";

export interface BrowserAnnotationDraft {
  readonly url: string;
  readonly selector?: string;
  readonly region: BrowserRegion;
  readonly note: string;
  readonly styles: BrowserStyles;
}

type Entry = BrowserAnnotationDraft & { id: string };

export interface BrowserDraftBinding {
  scope: string;
  entries: readonly Entry[];
  add(annotation: BrowserAnnotationDraft): boolean;
  remove(ids: readonly string[]): void;
}

const limit = 8;
const empty: readonly Entry[] = [];

export function useDesktopBrowserDraft(scope: string) {
  const current = useRef<Record<string, readonly Entry[]>>({});
  const [drafts, setDrafts] = useState(current.current);
  const publish = (next: typeof drafts) => {
    current.current = next;
    setDrafts(next);
  };
  const draft: BrowserDraftBinding = {
    scope,
    entries: drafts[scope] ?? empty,
    add(annotation) {
      const entries = current.current[scope] ?? empty;
      if (entries.length >= limit) return false;
      publish({ ...current.current, [scope]: [...entries, { ...annotation, id: crypto.randomUUID() }] });
      return true;
    },
    remove(ids) {
      const entries = current.current[scope];
      if (!entries?.length || !ids.length) return;
      const remaining = entries.filter((item) => !ids.includes(item.id));
      publish({ ...current.current, [scope]: remaining });
    },
  };
  const move = (source: string, destination: string) => {
    if (source === destination) return;
    const entries = current.current[source];
    const existing = current.current[destination] ?? empty;
    if (!entries?.length || existing.length + entries.length > limit) return;
    publish({ ...current.current, [source]: empty, [destination]: [...existing, ...entries] });
  };
  return { draft, move };
}

export function browserDraftPrompt(input: string, annotations: readonly Entry[]): string {
  if (!annotations.length) return input;
  const context = annotations.map(({ url, selector, region, note, styles }) => {
    const box = [region.x, region.y, region.width, region.height].map((value) => Math.round(value * 1000) / 10);
    const location = [url, selector, `Viewport region (% x, y, width, height): ${box.join(", ")}`].filter(Boolean);
    const changes = Object.entries(styles).map(([name, value]) => `${name}: ${value}`);
    return [...location, ...changes, note].filter(Boolean).join("\n");
  });
  return [input.trim(), ...context.map((item) => `Browser annotation\n${item}`)].filter(Boolean).join("\n\n");
}

export function DesktopBrowserDraftChips({ draft }: { draft?: BrowserDraftBinding }) {
  if (!draft?.entries.length) return null;
  return <div className="desktop-browser-draft-chips" aria-label="Browser annotations">
    {draft.entries.map((entry) => {
      const label = entry.note || entry.selector || "Marked region";
      return <div className="desktop-browser-draft-chip" key={entry.id}>
        <details>
          <summary><MousePointer2 size={14} /><span>{label}</span></summary>
          <div className="desktop-browser-draft-details">
            <strong>{label}</strong>
            <span>{entry.url}</span>
            {entry.selector ? <code>{entry.selector}</code> : null}
            {Object.entries(entry.styles).map(([property, value]) => <code key={property}>{property}: {value}</code>)}
          </div>
        </details>
        <button type="button" aria-label={`Remove annotation ${label}`} onClick={() => draft.remove([entry.id])}>
          <X size={13} />
        </button>
      </div>;
    })}
  </div>;
}
