import { buildReviewCommentPrompt, validateReviewPromptBudget, type ReviewCommentContext } from "@legioncode/client-ui";
import { MousePointerClick, X } from "lucide-react";
import { useRef, useState } from "react";
import type { BrowserRegion, BrowserStyles } from "../../shared/browser-annotation";
import { browserMarkColor, strokePoints, type BrowserStroke } from "./browser-annotation-marks";

export interface BrowserAnnotationDraft {
  readonly url: string;
  readonly selector?: string;
  readonly region: BrowserRegion;
  readonly note: string;
  readonly styles: BrowserStyles;
  readonly preview?: string;
  readonly strokes?: readonly BrowserStroke[];
}

type BrowserEntry = BrowserAnnotationDraft & { id: string; kind: "browser" };
type ReviewEntry = ReviewCommentContext & { kind: "review" };
type Entry = BrowserEntry | ReviewEntry;

export interface ReviewDraftBinding {
  reviewComments: readonly ReviewCommentContext[];
  addReview(comments: readonly ReviewCommentContext[]): boolean;
  remove(ids: readonly string[]): void;
}

export interface BrowserDraftBinding extends ReviewDraftBinding {
  scope: string;
  entries: readonly Entry[];
  add(annotation: BrowserAnnotationDraft): boolean;
}

const limit = 8;
const empty: readonly Entry[] = [];
const isBrowser = (entry: Entry): entry is BrowserEntry => entry.kind === "browser";
const isReview = (entry: Entry): entry is ReviewEntry => entry.kind === "review";

export function useDesktopBrowserDraft(scope: string, reviewScope = scope) {
  const current = useRef<Record<string, readonly Entry[]>>({});
  const [drafts, setDrafts] = useState(current.current);
  const publish = (next: typeof drafts) => {
    current.current = next;
    setDrafts(next);
  };
  const scopedEntries = drafts[scope] ?? empty;
  const reviewComments = (drafts[reviewScope] ?? empty).filter(isReview);
  const draft: BrowserDraftBinding = {
    scope,
    entries: scope === reviewScope ? scopedEntries : [...scopedEntries.filter(isBrowser), ...reviewComments],
    reviewComments,
    add(annotation) {
      const entries = current.current[scope] ?? empty;
      if (entries.filter(isBrowser).length >= limit) return false;
      publish({ ...current.current, [scope]: [...entries, { ...annotation, id: crypto.randomUUID(), kind: "browser" }] });
      return true;
    },
    addReview(comments) {
      const entries = current.current[reviewScope] ?? empty;
      const ids = new Set(entries.map(({ id }) => id));
      const added = comments.filter(({ id }) => !ids.has(id)).map((comment): ReviewEntry => ({ ...comment, kind: "review" }));
      if (!added.length) return true;
      const next = [...entries, ...added];
      if (!validateReviewPromptBudget(next.filter(isReview), "").ok) return false;
      publish({ ...current.current, [reviewScope]: next });
      return true;
    },
    remove(ids) {
      if (!ids.length) return;
      const next = { ...current.current };
      let changed = false;
      for (const key of new Set([scope, reviewScope])) {
        const entries = next[key] ?? empty;
        const remaining = entries.filter(({ id }) => !ids.includes(id));
        if (remaining.length === entries.length) continue;
        next[key] = remaining;
        changed = true;
      }
      if (changed) publish(next);
    },
  };
  const move = (source: string, destination: string, sourceReviewScope = source) => {
    if (source === destination || sourceReviewScope === destination) return;
    const sourceEntries = current.current[source] ?? empty;
    const sourceReviews = current.current[sourceReviewScope] ?? empty;
    const entries = source === sourceReviewScope
      ? sourceEntries
      : [...sourceEntries.filter(isBrowser), ...sourceReviews.filter(isReview)];
    if (!entries.length) return;
    const merged = [...(current.current[destination] ?? empty), ...entries];
    if (merged.filter(isBrowser).length > limit || !validateReviewPromptBudget(merged.filter(isReview), "").ok) return;
    const next = { ...current.current, [destination]: merged };
    if (source === sourceReviewScope) next[source] = empty;
    else {
      next[source] = sourceEntries.filter(isReview);
      next[sourceReviewScope] = sourceReviews.filter(isBrowser);
    }
    publish(next);
  };
  return { draft, move };
}

function browserDraftPrompt(input: string, annotations: readonly BrowserEntry[]): string {
  if (!annotations.length) return input;
  const context = annotations.map(({ url, selector, region, note, styles, strokes }) => {
    const box = [region.x, region.y, region.width, region.height].map((value) => Math.round(value * 1000) / 10);
    const location = [url, selector, `Viewport region (% x, y, width, height): ${box.join(", ")}`].filter(Boolean);
    const changes = Object.entries(styles).map(([name, value]) => `${name}: ${value}`);
    const drawing = strokes?.map((stroke) => strokePoints(stroke, 100, 16)).join("\n");
    return [...location, ...changes, note,
      drawing ? `Drawn paths (% x,y, origin top-left)\n${drawing}` : "",
    ].filter(Boolean).join("\n");
  });
  return [input.trim(), ...context.map((item) => `Browser annotation\n${item}`)].filter(Boolean).join("\n\n");
}

export function desktopDraftPrompt(input: string, entries: readonly Entry[]): string {
  const prompt = browserDraftPrompt(input, entries.filter(isBrowser));
  const comments = entries.filter(isReview);
  if (!comments.length) return prompt;
  const budget = validateReviewPromptBudget(comments, prompt);
  if (!budget.ok) throw new Error(budget.reason ?? "Review comments could not be added.");
  return buildReviewCommentPrompt(comments, prompt).prompt;
}

export function DesktopBrowserDraftChips({ draft }: { draft?: BrowserDraftBinding }) {
  const annotations = draft?.entries.filter(isBrowser) ?? [];
  if (!draft || !annotations.length) return null;
  return <div className="desktop-browser-draft-chips" aria-label="Browser annotations">
    {annotations.map((entry) => {
      const label = entry.note || entry.selector || (entry.strokes?.length ? "Drawing" : "Marked region");
      return <div className="desktop-browser-draft-chip" key={entry.id}>
        <details>
          <summary><MousePointerClick size={15} /><span>{label}</span></summary>
          <div className="desktop-browser-draft-details">
            <strong>{label}</strong>
            <span>{entry.url}</span>
            {entry.selector ? <code>{entry.selector}</code> : null}
            {entry.preview ? <img className="desktop-browser-draft-thumbnail" src={entry.preview} alt="Annotated area" />
              : entry.strokes?.length ? <svg className="desktop-browser-draft-drawing"
              viewBox="0 0 1000 1000" preserveAspectRatio="none" role="img" aria-label="Annotation drawing">
              {entry.strokes.map((stroke, index) => <polyline key={index} points={strokePoints(stroke, 1000)}
                fill="none" stroke={browserMarkColor} strokeWidth="2" strokeLinecap="round"
                strokeLinejoin="round" vectorEffect="non-scaling-stroke" />)}
            </svg> : null}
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
