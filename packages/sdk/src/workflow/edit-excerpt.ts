// A successful exact edit records both sides of the replacement, even when the
// file lives outside the primary Git snapshot. It does not record line offsets.
// Keep this separate from the saved Git patch and never infer file line numbers.
export function editExcerpt(input: Record<string, unknown>) {
  const { oldText, newText } = input;
  if (typeof oldText !== "string" || !oldText || typeof newText !== "string" ||
      oldText === newText || oldText.length + newText.length > 15_000) return undefined;
  const before = lines(oldText);
  const after = lines(newText);
  if (before.length + after.length > 500) return undefined;

  let prefix = 0;
  while (prefix < before.length && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < Math.min(before.length, after.length) - prefix &&
      before.at(-suffix - 1) === after.at(-suffix - 1)) suffix++;

  const removed = before.slice(prefix, before.length - suffix);
  const added = after.slice(prefix, after.length - suffix);
  if (!removed.length && !added.length) return undefined;
  return {
    text: [
      ...before.slice(Math.max(0, prefix - 2), prefix).map(line => " " + line),
      ...removed.map(line => "-" + line),
      ...added.map(line => "+" + line),
      ...before.slice(before.length - suffix, before.length - suffix + 2).map(line => " " + line),
    ].join("\n"),
    additions: added.length,
    deletions: removed.length,
    replaceAll: input.replaceAll === true,
  };
}

function lines(text: string) {
  const parts = text.split(/\r?\n/u);
  if (parts.at(-1) === "") parts.pop();
  return parts;
}
