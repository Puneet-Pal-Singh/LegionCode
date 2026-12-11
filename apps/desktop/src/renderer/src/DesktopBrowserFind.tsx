import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { Ref } from "react";
import type { BrowserEvent } from "../../shared/desktop-browser";

export function DesktopBrowserFind({ inputRef, query, result, onQuery, onStep, onClose }: {
  inputRef: Ref<HTMLInputElement>;
  query: string;
  result: BrowserEvent["find"];
  onQuery: (query: string) => void;
  onStep: (direction: "previous" | "next") => void;
  onClose: () => void;
}) {
  const matches = result?.query === query ? result.matches : undefined;
  return <form className="desktop-browser-find" aria-label="Find in page"
    onSubmit={(event) => { event.preventDefault(); if (matches) onStep("next"); }}
    onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
      if (event.key === "Enter" && event.shiftKey) { event.preventDefault(); if (matches) onStep("previous"); }
    }}>
    <input ref={inputRef} type="search" value={query} maxLength={256} placeholder="Find in page"
      aria-label="Find in page" autoComplete="off" spellCheck={false} onChange={(event) => onQuery(event.target.value)} />
    <output aria-live="polite">{matches === 0 ? "No matches" : matches ? `${result?.active ?? 0} of ${matches}` : ""}</output>
    <button type="button" className="desktop-sidebar-tab-action" aria-label="Previous match" title="Previous match"
      disabled={!matches} onClick={() => onStep("previous")}><ChevronUp size={16} /></button>
    <button type="button" className="desktop-sidebar-tab-action" aria-label="Next match" title="Next match"
      disabled={!matches} onClick={() => onStep("next")}><ChevronDown size={16} /></button>
    <button type="button" className="desktop-sidebar-tab-action" aria-label="Close find bar" title="Close find bar"
      onClick={onClose}><X size={16} /></button>
  </form>;
}
