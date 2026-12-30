import { ModelIdSchema, ProviderIdSchema, type HarnessModelsResponse } from "@repo/platform-protocol";
import { z } from "zod";

export const publicZenConnection = "opencode-public-free";
export const publicZenProvider = ProviderIdSchema.parse("opencode-zen");
export const publicZenGeneration = 1;

// The generic provider inventory discards Zen prices. Match the hosted public
// catalog contract and reject unknown charges, including additional tiers.
const zero = z.literal(0);
const freeChat = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*-free$/).pipe(ModelIdSchema),
  type: z.literal("chat"),
  owned_by: z.literal("opencode"),
  cost: z.object({
    text: z.object({
      input: z.object({
        price: zero,
        cache: z.object({ read: zero, write: zero.optional() }).strict(),
      }).strict(),
      output: z.object({ price: zero }).strict(),
    }).strict(),
  }).strict(),
});
const inventory = z.object({
  data: z.array(z.object({ id: z.string() }).passthrough()).max(2000),
});

// Only the built-in inventory is immutable. The host checks this exact binary
// on each resolution. Re-read remote prices and availability for every request.
export type DiscoverFreeModels = (path: string) => Promise<ReadonlyMap<string, string>>;
type Binary = { readonly path: string };
const builtIn = new WeakMap<Binary, ReturnType<DiscoverFreeModels>>();

async function nativeModels(binary: Binary, discover: DiscoverFreeModels) {
  const pending = builtIn.get(binary) ?? discover(binary.path);
  builtIn.set(binary, pending);
  try {
    return await pending;
  } catch (error) {
    if (builtIn.get(binary) === pending) builtIn.delete(binary);
    throw error;
  }
}

export async function publicZenModels(binary: Binary, discover: DiscoverFreeModels, signal?: AbortSignal): Promise<HarnessModelsResponse["models"]> {
  const native = await nativeModels(binary, discover);
  const response = await fetch("https://opencode.ai/zen/v1/models", {
    credentials: "omit", redirect: "error", cache: "no-store",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : AbortSignal.timeout(10_000),
  });
  if (!response.ok || !response.body) throw new Error("Zen prices unavailable");
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    size += chunk.byteLength;
    if (size > 4_000_000) {
      await reader.cancel();
      throw new Error("Unexpected Zen catalog size");
    }
    chunks.push(chunk);
  }
  const { data } = inventory.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  if (new Set(data.map(row => row.id)).size !== data.length) throw new Error("Ambiguous Zen model");
  const models: HarnessModelsResponse["models"] = [];
  for (const row of data) {
    const parsed = freeChat.safeParse(row);
    if (!parsed.success) continue;
    const { id } = parsed.data;
    const label = native.get(id);
    if (label) models.push({ id, label, publicFree: true });
  }
  if (!models.length) throw new Error("No verified free Zen chat models");
  return models;
}
