import { useId, useLayoutEffect, useRef, type MouseEvent, type ReactNode, type RefObject } from "react";
import { ProviderIcon } from "../../provider/ProviderIcon.js";
import { formatModelDisplayName } from "../../provider/modelDisplayName.js";
import { maskExamples } from "./assignments.js";
import { EditingMentions, type DraftModel } from "./EditingMentions.js";
import type { TeamProfile } from "./teamProfileStore.js";

const brands = {
  codex: ["openai", "OpenAI · Codex"],
  claude: ["claude", "Claude Code"],
  opencode: ["opencode", "OpenCode"],
  antigravity: ["gemini", "Antigravity"],
} as const;

function identify(token: string, profiles: readonly TeamProfile[]): TeamProfile | undefined {
  const qualified = token.match(/^([\p{L}\p{N}][\p{L}\p{N}_.\/-]*):([a-z]+)$/iu);
  if (!qualified) {
    const nickname = token.replace(/:$/u, "").toLowerCase();
    return profiles.find(profile => profile.name.toLowerCase() === nickname);
  }
  const [, name, qualifier] = qualified;
  if (!name || !qualifier) return;
  const harness = qualifier.toLowerCase();
  if (harness === "codex" || harness === "claude" || harness === "opencode" || harness === "antigravity") {
    return { name: formatModelDisplayName({ id: name, name }), modelId: name, harness };
  }
}

function MentionChip({ profile }: { profile: TeamProfile }) {
  const id = useId();
  const [icon, provider] = brands[profile.harness];
  return <>
    <button type="button" popoverTarget={id} aria-label={profile.name + ", " + provider + ", " + profile.modelId}
      className="inline-flex cursor-pointer max-w-full items-center gap-1.5 rounded-lg bg-white/10 px-2 py-0.5 align-middle text-[0.94em] font-medium text-zinc-100 ring-1 ring-inset ring-white/5 transition-colors hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-blue-400"
      onClick={event => {
        const panel = document.getElementById(id);
        if (!panel) return;
        const rect = event.currentTarget.getBoundingClientRect();
        panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 248)) + "px";
        const above = rect.top > window.innerHeight / 2;
        panel.style.top = above ? "auto" : rect.bottom + 6 + "px";
        panel.style.bottom = above ? window.innerHeight - rect.top + 6 + "px" : "auto";
      }}>
      <ProviderIcon providerId={icon} className="!size-[1.1rem] !text-zinc-100" />
      <span className="truncate">{profile.name}</span>
    </button>
    <div id={id} popover="auto" role="group" aria-label="Model details"
      className="fixed inset-auto m-0 w-[240px] max-w-[calc(100vw-16px)] max-h-[45dvh] overflow-auto rounded-xl border border-white/10 bg-zinc-900 p-3 text-sm text-zinc-100 shadow-xl">
      <div className="flex items-center gap-2 font-medium"><ProviderIcon providerId={icon} className="!size-[1.1rem]" />{provider}</div>
      <div className="mt-1 break-all text-zinc-300">{profile.modelId}</div>
    </div>
  </>;
}

interface MentionDraftProps {
  input: string;
  profiles: readonly TeamProfile[];
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  enabled: boolean;
  editing?: boolean;
  children: ReactNode;
}

export function MentionDraft({ input, profiles, textareaRef, enabled, editing, children }: MentionDraftProps) {
  const parts: ReactNode[] = [];
  const mentions: DraftModel[] = [];
  let start = 0;
  function appendText(end: number) {
    if (end > start) parts.push(<span key={"text" + start} data-offset={start}>{input.slice(start, end)}</span>);
  }
  if (enabled && input.length <= 31_000 && input.includes("@")) {
    for (const match of maskExamples(input).matchAll(/[^\s,()!?]+/gu)) {
      if (!match[0].startsWith("@")) continue;
      const token = match[0].slice(1).replace(/[.;]$/u, "");
      const profile = identify(token, profiles);
      if (!profile) continue;
      const end = match.index + 1 + token.length - Number(token.endsWith(":"));
      if (editing) {
        mentions.push({ start: match.index, end, profile });
        if (mentions.length === 64) break;
        continue;
      }
      appendText(match.index);
      parts.push(<MentionChip key={match.index} profile={profile} />);
      start = end;
    }
  }
  const preview = parts.length > 0;
  if (preview) appendText(input.length);
  const surface = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const field = textareaRef.current;
    const pane = surface.current;
    if (!preview || !field || !pane) return;
    // The shorter display names can change line wrapping. Preserve relative
    // position when switching surfaces, including when clicking a scrolled draft.
    const sync = (from: HTMLElement, to: HTMLElement) => {
      const extent = from.scrollHeight - from.clientHeight;
      if (extent > 0) to.scrollTop = (to.scrollHeight - to.clientHeight) * from.scrollTop / extent;
    };
    sync(field, pane);
    const restore = () => sync(pane, field);
    pane.addEventListener("scroll", restore);
    return () => pane.removeEventListener("scroll", restore);
  }, [preview, textareaRef]);

  function edit(event: MouseEvent<HTMLDivElement>) {
    if ((event.target as Element).closest("button, [popover]")) return;
    const field = textareaRef.current;
    if (!field) return;
    const caret = document.caretPositionFromPoint?.(event.clientX, event.clientY);
    const run = caret?.offsetNode.parentElement;
    const offset = run && event.currentTarget.contains(run) ? run.dataset.offset : undefined;
    const position = caret && offset !== undefined ? Number(offset) + caret.offset : input.length;
    const pane = event.currentTarget;
    const progress = pane.scrollTop / Math.max(1, pane.scrollHeight - pane.clientHeight);
    field.setSelectionRange(position, position);
    field.focus({ preventScroll: true });
    // Focus can restore the old scroll anchor after React reveals the field.
    requestAnimationFrame(() => {
      if (field === document.activeElement && field.value === input &&
          field.selectionStart === position && field.selectionEnd === position) {
        field.scrollTop = progress * (field.scrollHeight - field.clientHeight);
      }
    });
  }

  return <div className={preview ? "relative [&>textarea]:absolute [&>textarea]:top-0 [&>textarea]:pointer-events-none [&>textarea]:opacity-0" : editing ? "relative" : undefined}>
    {preview && <div ref={surface} onClick={edit}
      className="max-h-[200px] cursor-text overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] px-[0.2rem] py-[0.15rem] text-[length:var(--lc-text-body)] leading-relaxed text-white [.lc-composer-welcome-surface_&]:min-h-[3.5rem]">
      {parts}
    </div>}
    {children}
    {mentions.length > 0 && <EditingMentions field={textareaRef} input={input} mentions={mentions} />}
  </div>;
}
