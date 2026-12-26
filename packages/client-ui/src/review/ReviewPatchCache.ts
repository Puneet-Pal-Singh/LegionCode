import type { DiffContent } from "@repo/shared-types";

const MAX_FILES = 24;
const MAX_BYTES = 4 * 1024 * 1024;

// Approximate retained strings and line objects without serializing a patch.
// Oversized patches remain viewable, but are never kept for later navigation.
function patchBytes(key: string, diffs: readonly DiffContent[]): number {
  let bytes = 512 + 2 * key.length;
  for (const diff of diffs) {
    bytes += 256 + 2 * (diff.oldPath.length + diff.newPath.length);
    for (const hunk of diff.hunks) {
      bytes += 192 + 2 * hunk.header.length + 144 * hunk.lines.length;
      if (bytes > MAX_BYTES) return bytes;
      for (const line of hunk.lines) {
        bytes += 2 * line.content.length;
        if (bytes > MAX_BYTES) return bytes;
      }
    }
  }
  return bytes;
}

/** One cache per review scope. No cross-account or cross-turn lookup. */
export class ReviewPatchCache<T> {
  private readonly files = new Map<string, { value: T; bytes: number }>();
  private bytes = 0;

  get(key: string): T | undefined {
    const entry = this.files.get(key);
    if (!entry) return undefined;
    this.files.delete(key);
    this.files.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, diffs: readonly DiffContent[]): void {
    const previous = this.files.get(key);
    if (previous) {
      this.bytes -= previous.bytes;
      this.files.delete(key);
    }
    const bytes = patchBytes(key, diffs);
    if (bytes > MAX_BYTES) return;
    for (const [oldest, entry] of this.files) {
      if (this.files.size < MAX_FILES && this.bytes + bytes <= MAX_BYTES) break;
      this.files.delete(oldest);
      this.bytes -= entry.bytes;
    }
    this.files.set(key, { value, bytes });
    this.bytes += bytes;
  }

  *entries(): IterableIterator<[string, T]> {
    for (const [key, entry] of this.files) yield [key, entry.value];
  }

  clear(): void {
    this.files.clear();
    this.bytes = 0;
  }
}
