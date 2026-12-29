import { localSkillLimits } from "@repo/platform-protocol/skills";
import { z } from "zod";

// Fetch one public definition for review. No repository checkout, auth or redirects.
export async function publicInstructions(input: unknown) {
  try {
    const url = new URL(z.string().max(2048).parse(input));
    if (url.protocol !== "https:" || url.port || url.username || url.password || url.search || url.hash)
      throw new Error();
    const parts = url.pathname.slice(1).split("/");
    if (url.hostname === "github.com" && parts[2] === "blob") parts.splice(2, 1);
    else if (url.hostname !== "raw.githubusercontent.com") throw new Error();
    if (parts.length < 4 || !parts.every(part => /^[\w.-]+$/.test(part)) ||
        !/\.(md|json)$/i.test(parts.at(-1)!)) throw new Error();
    const response = await fetch("https://raw.githubusercontent.com/" + parts.join("/"), {
      redirect: "error", credentials: "omit", signal: AbortSignal.timeout(12000),
    });
    if (!response.ok || !response.body) throw new Error();
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.byteLength;
        if (length > localSkillLimits.importBytes) throw new Error();
        chunks.push(value);
      }
      return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
    } finally {
      await reader.cancel();
    }
  } catch {
    throw new Error("Could not load this public GitHub definition.");
  }
}
