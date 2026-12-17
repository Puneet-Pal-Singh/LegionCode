import { sanitizePromptForTitle } from "@repo/persistence/local";
import { z } from "zod";

export const THREAD_TITLE_MAX_CHARACTERS = 50;

/** Constrain the model's schema and validate plain text against the same limit. */
export const ThreadTitleOutputSchema = z
  .object({
    title: z
      .string()
      .min(1)
      .max(THREAD_TITLE_MAX_CHARACTERS)
      .describe("One short, specific task title in the user's language"),
  })
  .strict();

export type TitleOutputFailure =
  | "empty_output"
  | "malformed_output"
  | "multiline_output"
  | "title_too_long"
  | "meta_narration";

export type DecodedThreadTitle =
  | { ok: true; title: string }
  | { ok: false; reason: TitleOutputFailure };

export function decodeThreadTitle(value: unknown): DecodedThreadTitle {
  if (typeof value !== "string") {
    const envelope = ThreadTitleOutputSchema.safeParse(value);
    if (envelope.success) return validateTitle(envelope.data.title);
    return {
      ok: false,
      reason: envelope.error.issues.some((issue) => issue.code === "too_big")
        ? "title_too_long"
        : "malformed_output",
    };
  }
  const text = value.trim().replace(/^(?:<think>[\s\S]*?<\/think>\s*)+/iu, "");
  // A text-only model may wrap its entire JSON result in a Markdown fence.
  const cleaned =
    /^```(?:json)?\s*(\{[\s\S]*\})\s*```$/iu.exec(text)?.[1] ?? text;
  if (cleaned.startsWith("{")) {
    try {
      return decodeThreadTitle(JSON.parse(cleaned) as unknown);
    } catch {
      return { ok: false, reason: "malformed_output" };
    }
  }
  return validateTitle(cleaned);
}

const titleLabel = /^(?:(?:thread|chat) )?title\s*:\s*/iu;
const quotedTitle = /^(?:"(.*)"|'(.*)'|“(.*)”|‘(.*)’)$/u;

function validateTitle(value: string): DecodedThreadTitle {
  const trimmed = value.trim();
  if (/[\r\n\u2028\u2029]/u.test(trimmed))
    return { ok: false, reason: "multiline_output" };
  if (/``/u.test(trimmed)) return { ok: false, reason: "malformed_output" };
  let title = trimmed
    .replace(/[\u200b\u2060\ufeff\p{Bidi_Control}]/gu, "")
    .replace(/[\p{Cc}\p{Cs}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .replace(/`([^`]+)`/gu, "$1")
    .trim();
  // Labels, paired quotes and punctuation can nest in either order. Validate
  // only the final text so storing and reading it again cannot change its meaning.
  for (let pass = 0; ; pass++) {
    const next = title
      .replace(titleLabel, "")
      .replace(/[.!?。！？]+$/u, "")
      .trim()
      .replace(quotedTitle, "$1$2$3$4")
      .trim();
    if (next === title) break;
    if (pass === 3) return { ok: false, reason: "malformed_output" };
    title = next;
  }
  if (!title) return { ok: false, reason: "empty_output" };
  if (/`|<\/?think\b|^\{|^\[\s*["“{\[]/iu.test(title)) {
    return { ok: false, reason: "malformed_output" };
  }
  if (title.length > THREAD_TITLE_MAX_CHARACTERS) {
    return { ok: false, reason: "title_too_long" };
  }
  if (
    !/[\p{L}\p{N}]/u.test(title) ||
    /^(?:title|untitled(?: (?:task|chat|thread))?|new (?:task|chat|thread)|n\/a|null)$/iu.test(
      title,
    ) ||
    /^(?:first message|user message|input|prompt|instructions?|system|assistant|output|response)\s*:/iu.test(
      title,
    ) ||
    /^(?:here(?:'s| is) (?:a|the|your) (?:suggested )?title|i(?:'ll| will| can) )/iu.test(
      title,
    ) ||
    /^(?:[-*+•]|#{1,6})\s/u.test(title) ||
    /^(?:the )?user(?:'s)?\s+(?:goal|request|task|wants? me|is asking)\b/iu.test(
      title,
    ) ||
    /^(?:we|i|let(?:'s| us| me)|the task)\b.{0,48}\b(?:generate|create|write|output|produce|return|provide)\b.{0,32}\btitle\b/iu.test(
      title,
    ) ||
    /^(?:return|output|respond with|provide)\s+(?:only\s+)?(?:one|a|the)\s+(?:(?:plain-text|concise|brief|chat|thread|conversation)\s+)*title\b/iu.test(
      title,
    ) ||
    /^(?:generate|create|write)\s+(?:a|one)\s+(?:(?:concise|brief|chat|thread|conversation)\s+)*title\s+for\s+(?:(?:this|the|a)\s+)?(?:conversation|chat|thread|user request)\b/iu.test(
      title,
    )
  )
    return { ok: false, reason: "meta_narration" };
  // Keep the same privacy boundary even when a model supplies its own path or URL.
  if (sanitizePromptForTitle(title, { preserveFileNames: true }) !== title) {
    return { ok: false, reason: "malformed_output" };
  }
  return { ok: true, title };
}

export function normalizeGeneratedTitle(value: unknown): string | null {
  const result = decodeThreadTitle(value);
  return result.ok ? result.title : null;
}
