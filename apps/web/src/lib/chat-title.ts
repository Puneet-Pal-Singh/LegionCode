const FILE_MENTION_REGEX = /\b\S+\/\S+\.\w+\b|\b\S+\.\w{1,4}\b/g;
const COMMAND_NOISE_REGEX = /\b(npm|yarn|pnpm|bun|npx|node|git|docker|make|pip|brew|cargo|go|deno|rustc|clang|gcc|python)\s+\S+/gi;
const FILLER_WORDS = new Set([
  "the", "a", "an", "this", "that", "these", "those",
  "my", "your", "our", "its", "his", "her",
  "in", "on", "at", "to", "for", "of", "with", "by", "from", "into", "through", "during", "before", "after",
  "is", "are", "was", "were", "be", "been", "being", "have", "has", "had", "do", "does", "did",
  "and", "but", "or", "nor", "not", "so", "yet",
  "please", "can", "could", "will", "would", "shall", "should", "may", "might", "must",
  "let", "lets", "need", "wants", "want", "make", "makes",
]);

const MIN_WORDS = 3;
const MAX_WORDS = 5;

function trimPunctuation(word: string): string {
  return word.replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "");
}

function toTitleCase(word: string): string {
  if (word.length === 0) return word;
  if (word.includes(".") || word.includes("/")) return word;
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

function isFiller(word: string): boolean {
  return FILLER_WORDS.has(word.toLowerCase());
}

export function generateChatTitle(prompt: string): string {
  let cleaned = prompt.trim();

  cleaned = cleaned.replace(COMMAND_NOISE_REGEX, "");
  cleaned = cleaned.replace(FILE_MENTION_REGEX, "");

  cleaned = cleaned.replace(/['"]/g, "");
  cleaned = cleaned.replace(/[?¿!¡.…,:;]+$/g, "");

  const words = cleaned
    .split(/\s+/)
    .map(trimPunctuation)
    .filter((word) => word.length > 0);

  const filtered: string[] = [];
  for (const word of words) {
    if (!isFiller(word)) {
      filtered.push(word);
    }
    if (filtered.length >= MAX_WORDS) break;
  }

  if (filtered.length < MIN_WORDS) {
    const fallbackWords: string[] = [];
    for (const word of words) {
      fallbackWords.push(word);
      if (fallbackWords.length >= MAX_WORDS) break;
    }
    if (fallbackWords.length > 0) {
      return fallbackWords.map(toTitleCase).join(" ");
    }
    return "New Chat";
  }

  return filtered.map(toTitleCase).join(" ");
}
