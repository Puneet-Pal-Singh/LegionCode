import type { Readable, Writable } from "node:stream";
import { ModelIdSchema } from "@repo/platform-protocol";
import { z } from "zod";
import { CodexUsageReader } from "./CodexUsageReader.js";
import { initializeCodex } from "./initialize.js";
import { CodexStdioTransport } from "./transport/CodexStdioTransport.js";

export { codexSubscriptionAppServerArgs } from "./CodexAuthentication.js";

const modelPageLimit = 50;
const modelPageSchema = z.object({
  data: z
    .array(
      z.object({
        model: ModelIdSchema,
        hidden: z.literal(false),
        isDefault: z.boolean(),
      }),
    )
    .max(modelPageLimit),
  nextCursor: z.string().min(1).max(4_096).nullable(),
});

export interface CodexRuntimeInventory {
  readonly account: "chatgpt" | "api_key" | "signed_out" | "unavailable";
  readonly models:
    | { readonly state: "unavailable" }
    | {
        readonly state: "available";
        readonly count: number;
        readonly defaultModel: string | null;
        readonly hasMore: boolean;
      };
}

/** Read public metadata over the caller's private stdio. The caller owns process teardown. */
export async function readCodexRuntimeInventory(input: {
  readonly input: Writable;
  readonly output: Readable;
  readonly clientVersion: string;
  readonly requestTimeoutMs?: number;
  readonly signal?: AbortSignal;
}): Promise<CodexRuntimeInventory> {
  input.signal?.throwIfAborted();
  const transport = new CodexStdioTransport({
    input: input.input,
    output: input.output,
    requestTimeoutMs: input.requestTimeoutMs ?? 5_000,
    onNotification: () => {},
    onRequest: (request) => request.reject(-32601),
    onClose: () => {},
  });
  const closeTransport = () => transport.close();
  input.signal?.addEventListener("abort", closeTransport, { once: true });
  try {
    await initializeCodex(transport, input.clientVersion, false);
    transport.notify("initialized");
    const observation = await new CodexUsageReader(transport).account();
    let account: CodexRuntimeInventory["account"] = "unavailable";
    let models: CodexRuntimeInventory["models"] = { state: "unavailable" };
    if (observation.requiresOpenaiAuth) {
      switch (observation.route) {
        case "subscription":
          account = "chatgpt";
          break;
        case "api_key":
          account = "api_key";
          break;
        case "unavailable":
          if (!observation.accountPresent) account = "signed_out";
          break;
      }
    }
    // Codex can supply its bundled catalog before an account is connected.
    const response = await transport
      .request("model/list", {
        includeHidden: false,
        limit: modelPageLimit,
      })
      .catch(() => undefined);
    const page = modelPageSchema.safeParse(response);
    if (page.success) {
      const defaults = page.data.data.filter((model) => model.isDefault);
      models = {
        state: "available",
        count: page.data.data.length,
        defaultModel:
          defaults.length === 1 ? (defaults[0]?.model ?? null) : null,
        hasMore: page.data.nextCursor !== null,
      };
    }
    input.signal?.throwIfAborted();
    return { account, models };
  } finally {
    input.signal?.removeEventListener("abort", closeTransport);
    transport.close();
  }
}
