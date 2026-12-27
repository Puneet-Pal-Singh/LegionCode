import { z } from "zod";

// The CLI normalizes unknown prices to zero. Independently check the public
// Zen price list before each launch. Never pass a prompt, account or model ID.
const zero = z.literal(0);
const publicChat = z.object({
  id: z.string().min(1).max(192),
  type: z.literal("chat"),
  owned_by: z.literal("opencode"),
  cost: z.strictObject({
    text: z.strictObject({
      input: z.strictObject({
        price: zero,
        cache: z.strictObject({ read: zero, write: zero.optional() }),
      }),
      output: z.strictObject({ price: zero }),
    }),
  }),
});

export async function publicZenModels(signal) {
  const response = await fetch("https://opencode.ai/zen/v1/models", {
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    redirect: "error", credentials: "omit", cache: "no-store",
  });
  if (!response.ok || !response.body) throw new Error("Zen prices unavailable");
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > 4_000_000) throw new Error("Unexpected Zen catalog");
    chunks.push(chunk);
  }
  const rows = z.array(z.object({ id: z.string() }).passthrough()).max(2000)
    .parse(JSON.parse(Buffer.concat(chunks).toString("utf8")).data);
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error("Ambiguous Zen model");
  return new Set(rows.filter(row => publicChat.safeParse(row).success).map(row => row.id));
}
