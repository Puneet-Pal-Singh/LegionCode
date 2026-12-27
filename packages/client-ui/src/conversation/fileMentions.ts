export interface FileMentionMatch {
  start: number;
  end: number;
  query: string;
}

export interface FileMentionToken {
  start: number;
  end: number;
  path: string;
  displayName: string;
  directory: string;
}

interface RankedCandidate {
  path: string;
  score: number;
}

const MAX_FILE_MENTION_RESULTS = 8;

export function findActiveFileMention(
  input: string,
  caretIndex: number,
): FileMentionMatch | null {
  const safeCaretIndex = Math.max(0, Math.min(caretIndex, input.length));
  let index = input.indexOf("@");

  while (index !== -1 && index < safeCaretIndex) {
    if (!isMentionTrigger(input, index)) {
      index = input.indexOf("@", index + 1);
      continue;
    }

    const token = parseMentionToken(input, index);
    if (!token) {
      index = input.indexOf("@", index + 1);
      continue;
    }

    if (
      safeCaretIndex > token.start &&
      safeCaretIndex <= token.activeEnd
    ) {
      return {
        start: token.start,
        end: token.end,
        query: token.quoted
          ? unescapeQuotedMention(input.slice(token.queryStart, safeCaretIndex))
          : input.slice(token.queryStart, safeCaretIndex),
      };
    }

    index = input.indexOf("@", Math.max(token.end, index + 1));
  }

  return null;
}

export function applyFileMention(
  input: string,
  mention: FileMentionMatch,
  filePath: string,
  insertedPath = filePath,
  forceQuote = false,
): { nextValue: string; nextCaret: number } {
  const insertedMention = `@${formatMentionPath(insertedPath, forceQuote)} `;
  const nextValue =
    input.slice(0, mention.start) + insertedMention + input.slice(mention.end);

  return {
    nextValue,
    nextCaret: mention.start + insertedMention.length,
  };
}

export function filterFileMentionCandidates(
  filePaths: string[],
  query: string,
  limit = MAX_FILE_MENTION_RESULTS,
): string[] {
  return createFileMentionSearch(filePaths)(query, limit);
}

/** Normalize a tree once while the picker is active. Keep only the visible
 * best matches, in the same score and locale order as a stable full sort. */
export function createFileMentionSearch(paths: readonly string[]) {
  const candidates = paths.map(path => ({
    path,
    normalizedPath: path.toLowerCase(),
    fileName: path.slice(path.lastIndexOf("/") + 1).toLowerCase(),
  }));
  return (query: string, limit = MAX_FILE_MENTION_RESULTS): string[] => {
    const term = query.trim().toLowerCase();
    const segment = "/" + term;
    const best: RankedCandidate[] = [];
    // Large custom limits favor sorting once over maintaining a long list.
    const capacity = limit < 0 || limit > MAX_FILE_MENTION_RESULTS ? Infinity : Math.trunc(limit);
    if (!capacity) return [];
    for (const { path, normalizedPath, fileName } of candidates) {
      const score = !term ? 1
        : fileName === term ? 100
        : fileName.startsWith(term) ? 90
        : normalizedPath.startsWith(term) ? 80
        : normalizedPath.includes(segment) ? 70
        : normalizedPath.includes(term) ? 60 : 0;
      if (!score) continue;
      if (capacity === Infinity) {
        best.push({ path, score });
        continue;
      }
      const last = best[capacity - 1];
      if (last && (last.score > score || (last.score === score && last.path.localeCompare(path) <= 0))) continue;
      let index = best.length;
      while (index > 0) {
        const previous = best[index - 1]!;
        if (previous.score > score || (previous.score === score && previous.path.localeCompare(path) <= 0)) break;
        index--;
      }
      best.splice(index, 0, { path, score });
      if (best.length > capacity) best.pop();
    }
    if (capacity === Infinity) best.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));
    return best.slice(0, limit).map(candidate => candidate.path);
  };
}

export function listFileMentions(input: string): FileMentionToken[] {
  const mentions: FileMentionToken[] = [];
  let index = 0;

  while (index < input.length) {
    if (!isMentionTrigger(input, index)) {
      index += 1;
      continue;
    }

    const token = parseMentionToken(input, index);
    if (!token) {
      index += 1;
      continue;
    }

    const rawPath = token.quoted
      ? unescapeQuotedMention(input.slice(token.queryStart, token.end - 1))
      : input.slice(token.queryStart, token.end);
      const normalizedPath = rawPath.trim();

    if (normalizedPath) {
      const segments = normalizedPath.split("/").filter(Boolean);
      const displayName = segments[segments.length - 1] ?? normalizedPath;
      const directory =
        segments.length > 1 ? segments.slice(0, -1).join("/") : "";

      mentions.push({
        start: token.start,
        end: token.end,
        path: normalizedPath,
        displayName,
        directory,
      });
    }

    index = Math.max(token.end, index + 1);
  }

  return mentions;
}

export function composeInputWithFileMentions(
  text: string,
  mentionPaths: string[],
): string {
  const normalizedText = text.trim();
  const mentionText = mentionPaths
    .map((path) => `@${formatMentionPath(path)}`)
    .join(" ");

  if (normalizedText && mentionText) {
    return `${normalizedText} ${mentionText}`;
  }

  return normalizedText || mentionText;
}

export function removeFileMentionsFromInput(input: string): string {
  const mentions = listFileMentions(input);
  if (mentions.length === 0) {
    return input;
  }

  let nextValue = input;
  for (let index = mentions.length - 1; index >= 0; index -= 1) {
    const mention = mentions[index];
    if (!mention) {
      continue;
    }

    nextValue = nextValue.slice(0, mention.start) + nextValue.slice(mention.end);
  }

  return nextValue.replace(/\s{2,}/g, " ").trim();
}

export function getPreferredMentionPath(
  filePath: string,
  allFilePaths: string[],
): string {
  if (requiresQuotedMention(filePath)) {
    return filePath;
  }

  const name = filePath.slice(filePath.lastIndexOf("/") + 1);
  const target = name.toLowerCase();
  let matched = false;
  for (const candidate of allFilePaths) {
    if (candidate.slice(candidate.lastIndexOf("/") + 1).toLowerCase() !== target) continue;
    if (matched) return filePath;
    matched = true;
  }
  return matched ? name : filePath;
}

function formatMentionPath(filePath: string, forceQuote = false): string {
  if (!forceQuote && !requiresQuotedMention(filePath)) {
    return filePath;
  }

  return `"${escapeQuotedMention(filePath)}"`;
}

function requiresQuotedMention(filePath: string): boolean {
  return /\s/.test(filePath) || /["\\]/.test(filePath);
}

interface ParsedMentionToken {
  start: number;
  end: number;
  queryStart: number;
  activeEnd: number;
  quoted: boolean;
}

function isMentionTrigger(input: string, index: number): boolean {
  if (input[index] !== "@") {
    return false;
  }

  const previousChar = input[index - 1];
  return !previousChar || /\s/.test(previousChar);
}

function parseMentionToken(
  input: string,
  start: number,
): ParsedMentionToken | null {
  const nextCharacter = input[start + 1];
  if (nextCharacter === "\"") {
    return parseQuotedMentionToken(input, start);
  }

  return parseUnquotedMentionToken(input, start);
}

function parseQuotedMentionToken(
  input: string,
  start: number,
): ParsedMentionToken {
  const queryStart = start + 2;
  let index = queryStart;
  let escaped = false;

  while (index < input.length) {
    const character = input[index];

    if (escaped) {
      escaped = false;
      index += 1;
      continue;
    }

    if (character === "\\") {
      escaped = true;
      index += 1;
      continue;
    }

    if (character === "\"") {
      return {
        start,
        end: index + 1,
        queryStart,
        activeEnd: index,
        quoted: true,
      };
    }

    index += 1;
  }

  return {
    start,
    end: input.length,
    queryStart,
    activeEnd: input.length,
    quoted: true,
  };
}

function parseUnquotedMentionToken(
  input: string,
  start: number,
): ParsedMentionToken {
  let index = start + 1;

  while (index < input.length && !/\s/.test(input[index] ?? "")) {
    index += 1;
  }

  return {
    start,
    end: index,
    queryStart: start + 1,
    activeEnd: index,
    quoted: false,
  };
}

function escapeQuotedMention(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"");
}

function unescapeQuotedMention(value: string): string {
  return value.replace(/\\"/g, "\"").replace(/\\\\/g, "\\");
}
