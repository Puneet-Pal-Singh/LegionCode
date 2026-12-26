import { sanitizePromptForTitle } from "@repo/persistence/local";

export const THREAD_TITLE_INPUT_MAX_CHARACTERS = 4_000;

/** Keep the opening subject and the final ask when a long paste separates them. */
export function buildThreadTitleInput(prompt: string): string {
  const request = sanitizePromptForTitle(prompt, { preserveFileNames: true });
  if (request.length <= THREAD_TITLE_INPUT_MAX_CHARACTERS) return request;

  const characters = Array.from(request);
  if (characters.length <= THREAD_TITLE_INPUT_MAX_CHARACTERS) return request;
  const separator = " … ";
  const budget = THREAD_TITLE_INPUT_MAX_CHARACTERS - separator.length;
  const head = characters.slice(0, Math.ceil(budget / 2)).join("");
  const tail = characters.slice(-Math.floor(budget / 2)).join("");
  return head.trimEnd() + separator + tail.trimStart();
}
