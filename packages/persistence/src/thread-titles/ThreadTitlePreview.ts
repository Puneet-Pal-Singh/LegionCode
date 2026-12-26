const FALLBACK_TITLE = "New task";
const MAX_PREVIEW_CHARACTERS = 50;
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Render a useful first request even when no model is available. */
export function buildThreadTitlePreview(prompt: string): string {
  const request = sanitizePromptForTitle(prompt, { preserveFileNames: true });
  const subject = request
    .replace(/^(?:hi|hey|hello)[,!.]?\s+(?=\S)/iu, "")
    .replace(/^(?:(?:can|could|would) you (?:please )?|please )/iu, "")
    .replace(/[.!?。！？]+$/u, "")
    .trim();
  if (!subject) return FALLBACK_TITLE;
  // Preserve identifiers such as useSession and models.ts at the start of a request.
  const title = subject.replace(/^\p{Ll}(?=\p{Ll}*(?:\s|$))/u, (c) =>
    c.toUpperCase(),
  );
  if (title.length <= MAX_PREVIEW_CHARACTERS) return title;

  const firstSentence = title.match(/^(.+?)(?:[.!?](?:\s|$)|[。！？])/u)?.[1];
  if (firstSentence && firstSentence.length <= MAX_PREVIEW_CHARACTERS)
    return firstSentence;

  let excerpt = "";
  for (const { segment } of graphemes.segment(title)) {
    if (excerpt.length + segment.length >= MAX_PREVIEW_CHARACTERS) break;
    excerpt += segment;
  }
  const boundary = excerpt.lastIndexOf(" ");
  // Keep a recognizable part of a long identifier instead of just "Fix…".
  if (boundary >= MAX_PREVIEW_CHARACTERS / 2 && title[excerpt.length] !== " ")
    excerpt = excerpt.slice(0, boundary);
  const phrase = excerpt
    .trimEnd()
    .replace(/\s+(?:a|an|the|in|on|for|and|to|with|of)$/iu, "");
  return phrase ? phrase + "…" : FALLBACK_TITLE;
}

/** Remove client context before flattening Markdown or applying either title budget. */
function requestText(prompt: string): string {
  const text = composerText(prompt.replace(/\r\n?/gu, "\n"))
    .replace(
      /<(environment_context|external_codex_apps_open_page|system-reminder|instructions)>[\s\S]*?<\/\1>/giu,
      " ",
    )
    .replace(/^#{1,6}[ \t]+AGENTS\.md instructions[^\n]*$/gimu, " ")
    .replace(/```[\s\S]*?(?:```|$)/gu, " ");
  const heading =
    /^#{1,6}[ \t]+My request(?: for Codex)?(?:[ \t]*:|[ \t]*$)[ \t]*/imu.exec(
      text,
    );
  return heading ? text.slice(heading.index + heading[0].length) : text;
}

/** Keep review notes and browser annotations free of source lines and viewport geometry. */
function composerText(prompt: string): string {
  let text = prompt;
  const reviewHeading = "Please address the following review comments:\n\n";
  if (text.startsWith(reviewHeading + "# Request 1\n")) {
    text = text
      .slice(reviewHeading.length)
      .split(/\n\n(?=# Request \d+\n|Additional instructions:\n)/u)
      .map(reviewText)
      .join("\n");
  }
  if (!text.includes("Browser annotation\n")) return text;
  const changes = new Set<string>();
  const notes = text
    .replace(
      /^Browser annotation\n(?:.*\n){1,2}Viewport region \(% x, y, width, height\): .*((?:\n(?:font-family|font-size|font-weight|line-height|color|background-color|opacity|border-radius|border-color|border-width|width|height|padding|margin|gap): .*)*)$/gmu,
      (_, styles: string) => {
        for (const match of styles.matchAll(/^([a-z-]+): /gmu))
          changes.add(match[1]!.replaceAll("-", " "));
        return "";
      },
    )
    .replace(/^Drawn paths \(% x,y, origin top-left\)(?:\n[\d, ]+)+/gmu, "")
    .trim();
  if (notes) return notes;
  return changes.size
    ? `Update ${[...changes].join(", ")}`
    : "Review browser annotation";
}

function reviewText(section: string): string {
  const match =
    /^# Request \d+\nFile: (.+)\nLine: \d+.*\n(?:Line preview: .*\n)?Comment: ([\s\S]*)$/u.exec(
      section,
    );
  if (!match) return section.replace(/^Additional instructions:\n/u, "");
  const file = fileBasename(match[1]!).trim();
  const note = match[2]!.trim();
  return file ? `${note.replace(/\.$/u, "")} (${file}).` : note;
}

/** Both the sidebar and the title model see only the sanitized request. */
export function sanitizePromptForTitle(
  prompt: string,
  options: { preserveFileNames?: boolean } = {},
): string {
  const text = requestText(prompt)
    .replace(/[\u200b\u2060\ufeff\p{Bidi_Control}]/gu, "")
    .replace(/!?\[([^[\]\n]*)\]\([^\s)]*\)/gu, "$1")
    .replace(/\*\*/gu, "")
    .replace(/^[ \t]*(?:(?:#{1,6}|[-*+>])[ \t]+)+/gmu, "")
    .replace(
      /["']?(?:api[ _-]?key|token|authorization|password)["']?\s*[:=]\s*(?:(?:Bearer|Basic)\s+)?(?:"[^"\n]*"|'[^'\n]*'|\S+)/giu,
      " ",
    )
    .replace(/\bBearer\s+\S+/giu, " ")
    .replace(/\b(?:sk[-_]|gh[opsu]_)[A-Za-z0-9_-]+\b/gu, " ")
    .replace(/(?<![\w.+-])[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/gu, " ")
    .replace(/https?:\/\/[^\s]+/giu, (url) => {
      const issue = /\/(pull|issues)\/(\d+)\b/u.exec(url);
      return issue
        ? (issue[1] === "pull" ? "PR #" : "issue #") + issue[2]
        : " ";
    });
  return sanitizeReferences(text, options.preserveFileNames ?? false)
    .replace(/`/gu, "")
    .replace(/[\p{Cc}\p{Cs}\s]+/gu, " ")
    .trim();
}

function sanitizeReferences(text: string, preserveFileNames: boolean): string {
  const file = (path: string) => (preserveFileNames ? fileBasename(path) : " ");
  const reference = (path: string) =>
    preserveFileNames && /^\/(?:api|v\d+)(?:\/[\w-]+)+\.?$/u.test(path)
      ? path
      : file(path);
  return (
    text
      // The composer quotes mentions with spaces and escapes embedded quotes.
      .replace(/@"((?:\\.|[^"\\\n])*)"/gu, (_, path: string) => file(path))
      .replace(/@[^\s,;:!?()`"']+(?::\d+){0,2}/gu, (mention) => {
        if (preserveFileNames && /^@[\w-]+\/[\w-]+\.?$/u.test(mention))
          return mention;
        return file(mention.slice(1));
      })
      // Resolve quoted paths before dropping inline Markdown or splitting on spaces.
      .replace(
        /(["'`“‘])((?:file:\/\/|~?\/|\.{1,2}\/|[A-Za-z]:[\\/]|\\\\)[^\n“‘]*?)(?:\1|[”’])/gu,
        (_, _quote: string, path: string) => reference(path),
      )
      .replace(
        /(^|[\s("'’“‘`=])((?:file:\/\/|~?\/|\.{1,2}\/|[A-Za-z]:[\\/]|\\\\)(?:\\ |[^\s)"'`,;!?])*)/gu,
        (_, prefix: string, path: string) => prefix + reference(path),
      )
  );
}

function fileBasename(value: string): string {
  const basename =
    value
      .split(/[\\/]/u)
      .at(-1)
      ?.replace(/(?::\d+){1,2}\.?$|\.$/u, "") ?? "";
  return /^[\p{L}\p{M}\p{N}_. -]+\.[A-Za-z0-9]{1,12}$/u.test(basename)
    ? basename
    : " ";
}
