import { useLayoutEffect, useRef, type RefObject } from "react";
import { ProviderIcon } from "../../provider/ProviderIcon.js";
import type { TeamProfile } from "./teamProfileStore.js";

export interface DraftModel {
  start: number;
  end: number;
  profile: TeamProfile;
}

// The native field owns selection, undo, accessibility and IME. Measure the
// exact token range in its scrollable text, without changing the prompt.
export function EditingMentions({ field, input, mentions }: {
  field: RefObject<HTMLTextAreaElement | null>;
  input: string;
  mentions: DraftModel[];
}) {
  const layer = useRef<HTMLDivElement>(null);
  const mirror = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const textarea = field.current;
    const container = layer.current;
    const layout = mirror.current;
    const text = layout?.firstChild;
    if (!textarea || !container || !layout || !text || !mentions.length) return;
    const chips = Array.from(container.querySelectorAll<HTMLElement>("[data-model]"));
    function draw() {
      if (!textarea || !container || !layout || !text) return;
      const style = getComputedStyle(textarea);
      Object.assign(layout.style, {
        width: textarea.clientWidth + "px", font: style.font, lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing, wordSpacing: style.wordSpacing,
        padding: style.padding, whiteSpace: style.whiteSpace, tabSize: style.tabSize,
        overflowWrap: style.overflowWrap, wordBreak: style.wordBreak, direction: style.direction,
      });
      const origin = layout.getBoundingClientRect();
      const range = document.createRange();
      const positions = mentions.map(({ start, end }) => {
        range.setStart(text, start);
        range.setEnd(text, end);
        const rects = range.getClientRects();
        return rects.length === 1 ? rects[0] : undefined;
      });
      chips.forEach((chip, i) => {
        const rect = positions[i];
        const token = mentions[i]!;
        // Editing a token or selecting its text reveals its exact spelling.
        const editing = textarea.selectionStart < token.end && textarea.selectionEnd > token.start;
        chip.hidden = !rect || editing || rect.width < 32;
        if (!chip.hidden && rect) {
          chip.style.left = rect.left - origin.left + "px";
          chip.style.top = rect.top - origin.top + rect.height / 2 + "px";
          chip.style.width = rect.width + "px";
        }
      });
    }
    const scroll = () => {
      container.style.transform = "translate(" + -textarea.scrollLeft + "px," + -textarea.scrollTop + "px)";
    };
    const resize = new ResizeObserver(draw);
    resize.observe(textarea);
    textarea.addEventListener("scroll", scroll);
    textarea.addEventListener("select", draw);
    document.addEventListener("selectionchange", draw);
    document.fonts?.addEventListener("loadingdone", draw);
    draw();
    scroll();
    return () => {
      resize.disconnect();
      textarea.removeEventListener("scroll", scroll);
      textarea.removeEventListener("select", draw);
      document.removeEventListener("selectionchange", draw);
      document.fonts?.removeEventListener("loadingdone", draw);
    };
  }, [field, input, mentions]);

  return <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden select-none">
    <div ref={layer} className="relative">
      <div ref={mirror} className="invisible box-border">{input}</div>
      {mentions.map(({ start, profile }) => <span key={start} data-model=""
        className="absolute -translate-y-1/2 rounded-md bg-zinc-800 text-zinc-100">
        <span className="flex h-[1.4em] items-center justify-center gap-1 px-0.5 text-sm">
          <ProviderIcon providerId={profile.harness === "antigravity" ? "gemini" : profile.harness === "codex" ? "openai" : profile.harness}
            className="!size-[1em] !text-zinc-100" />
          <bdi className="min-w-0 truncate font-medium">{profile.name}</bdi>
        </span>
      </span>)}
    </div>
  </div>;
}
