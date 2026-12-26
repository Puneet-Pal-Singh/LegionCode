import { ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { useDeferredValue, useMemo, useRef, useState } from "react";
import type { DiffContent } from "@repo/shared-types";
import type { AnnotationSide } from "@pierre/diffs";
import { hideWhitespaceOnlyChanges } from "./desktop-diff-display.js";

export type SearchableDiff = {
  path: string;
  section?: string;
  diff: DiffContent;
};

export type DiffMatch = Omit<SearchableDiff, "diff"> & {
  side: AnnotationSide;
  line: number;
  offset: number;
  length: number;
};

const MAX_MATCHES = 10_000;

export function useDesktopDiffFind(getPatches: () => readonly SearchableDiff[], ignoreWhitespace: boolean, loading: boolean) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const deferred = useDeferredValue(query);
  const matches = useMemo(() => {
    if (!open || !deferred.trim()) return [];
    const expression = new RegExp(deferred.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
    const hits: DiffMatch[] = [];
    for (const { path, section, diff } of getPatches()) {
      const content = ignoreWhitespace ? hideWhitespaceOnlyChanges(diff) : diff;
      for (const hunk of content.hunks) {
        for (const row of hunk.lines) {
          const side = row.type === "deleted" ? "deletions" : "additions";
          const line = side === "deletions" ? row.oldLineNumber : row.newLineNumber;
          if (line === undefined) continue;
          for (const hit of row.content.matchAll(expression)) {
            hits.push({ path, section, side, line, offset: hit.index, length: hit[0].length });
            if (hits.length === MAX_MATCHES) return hits;
          }
        }
      }
    }
    return hits;
  }, [open, deferred, getPatches, ignoreWhitespace]);
  const current = matches.length ? Math.min(index, matches.length - 1) : 0;
  return {
    open,
    match: matches[current],
    show() {
      setOpen(true);
      requestAnimationFrame(() => { input.current?.focus(); input.current?.select(); });
    },
    bar: open ? (
      <form className="desktop-browser-find" aria-label="Find in diff" onSubmit={(event) => event.preventDefault()}>
        <Search size={15} aria-hidden="true" />
        <input ref={input} type="search" aria-label="Find text in diff" placeholder="Find in diff" maxLength={256} value={query}
          onChange={(event) => { setQuery(event.currentTarget.value); setIndex(0); }}
          onKeyDown={(event) => {
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setOpen(false); }
            if (event.key === "Enter") { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
          }} />
        <output aria-live="polite">
          {query !== deferred || (loading && query.trim()) ? "Searching…" : matches.length
            ? `${current + 1} of ${matches.length.toLocaleString()}${matches.length === MAX_MATCHES ? "+" : ""}`
            : query.trim() ? "No matches" : ""}
        </output>
        <button type="button" className="desktop-sidebar-tab-action" aria-label="Previous diff match"
          onClick={() => step(-1)} disabled={!matches.length}><ChevronUp size={15} /></button>
        <button type="button" className="desktop-sidebar-tab-action" aria-label="Next diff match"
          onClick={() => step(1)} disabled={!matches.length}><ChevronDown size={15} /></button>
        <button type="button" className="desktop-sidebar-tab-action" aria-label="Close diff search"
          onClick={() => setOpen(false)}><X size={15} /></button>
      </form>
    ) : null,
  };

  function step(delta: number) {
    if (matches.length) setIndex((currentIndex) => (Math.min(currentIndex, matches.length - 1) + delta + matches.length) % matches.length);
  }
}
