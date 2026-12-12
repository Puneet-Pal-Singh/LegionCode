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

  const firstSentence = title.match(/^(.+?)[.!?。！？](?:\s|$)/u)?.[1];
  if (firstSentence && firstSentence.length <= MAX_PREVIEW_CHARACTERS)
    return firstSentence;

  let excerpt = "";
  for (const { segment } of graphemes.segment(title)) {
    if (excerpt.length + segment.length >= MAX_PREVIEW_CHARACTERS) break;
    excerpt += segment;
  }
  const boundary = excerpt.lastIndexOf(" ");
  if (boundary > 0 && title[excerpt.length] !== " ")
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
  const heading = /^#{1,6}[ \t]+My request(?: for Codex)?:[ \t]*/imu.exec(text);
  return heading ? text.slice(heading.index + heading[0].length) : text;
}

/** Keep review notes and browser annotations free of source lines and viewport geometry. */
function composerText(prompt: string): string {
  let text = prompt;
  const reviewHeading = "Please address the following review comments:\n\n";
  if (text.startsWith(reviewHeading + "# Request 1\n")) {
    text = text
      .slice(reviewHeading.length)
      .replace(
        /^# Request \d+\nFile: (.+)\nLine: \d+.*\n(?:Line preview: .*\n)?Comment: (.*)$/gmu,
        (_, path: string, note: string) => {
          const file = fileBasename(path).trim();
          return file ? `${note.replace(/\.$/u, "")} (${file}).` : note;
        },
      )
      .replace(/^Additional instructions:\n/mu, "");
  }
  if (!text.includes("Browser annotation\n")) return text;
  return text
    .replace(
      /^Browser annotation\n(?:.*\n){1,2}Viewport region \(% x, y, width, height\): .*$/gmu,
      "",
    )
    .replace(/^Drawn paths \(% x,y, origin top-left\)(?:\n[\d, ]+)+/gmu, "");
}

/** Both the sidebar and the title model see only the sanitized request. */
export function sanitizePromptForTitle(
  prompt: string,
  options: { preserveFileNames?: boolean } = {},
): string {
  return requestText(prompt)
    .replace(/^[ \t]*(?:#{1,6}|[-*+>])[ \t]+/gmu, "")
    .replace(/!?\[([^[\]\n]*)\]\([^\s)]*\)/gu, "$1")
    .replace(/`|\*\*/gu, "")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(
      /(?:api[_-]?key|token|authorization|password)["']?\s*[:=]\s*(?:Bearer\s+)?(?:"[^"]*"|'[^']*'|\S+)/giu,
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
    })
    .replace(/@[^\s,;:!?()]+/gu, (value) => {
      if (!options.preserveFileNames) return " ";
      // Scoped packages and file mentions share the same leading @.
      if (/^@[\w-]+\/[\w-]+$/u.test(value)) return value;
      return fileBasename(value.slice(1));
    })
    .replace(
      /(^|[\s("'’])(?:~?\/|[A-Za-z]:\\)([^\s)"',;!?]*)/gu,
      (value, prefix: string, path: string) => {
        if (!options.preserveFileNames) return " ";
        if (/^\/(?:api|v\d+)(?:\/[\w-]+)+$/u.test(value.slice(prefix.length)))
          return value;
        return prefix + fileBasename(path);
      },
    )
    .replace(/\s+/gu, " ")
    .trim();
}

function fileBasename(value: string): string {
  const basename = value.split(/[\\/]/u).at(-1)?.replace(/\.$/u, "") ?? "";
  return /^[\w.-]+\.[A-Za-z0-9]{1,12}$/u.test(basename) ? basename : " ";
}
