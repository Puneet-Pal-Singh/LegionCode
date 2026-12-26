import type { AppServerClient } from "@legioncode/sdk";

export type RepositorySource = { owner: string; repo: string; ref: string };
export type ReadContents = AppServerClient["getRepositoryContents"];

export async function readRepositoryText(read: ReadContents, source: RepositorySource, path: string) {
  const { contents } = await read({ ...source, path });
  if (Array.isArray(contents) || contents.type !== "file" || contents.path !== path ||
      contents.encoding !== "base64" || !contents.content || contents.size > 128_000 ||
      contents.content.length > 180_000) throw new Error("Unsupported file");
  const bytes = Uint8Array.from(atob(contents.content), char => char.charCodeAt(0));
  if (bytes.length !== contents.size || bytes.includes(0)) throw new Error("Invalid file");
  return { text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), sha: contents.sha };
}
