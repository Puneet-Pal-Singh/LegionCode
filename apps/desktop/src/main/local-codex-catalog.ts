import { spawn } from "node:child_process";
import {
  CodexStdioTransport,
  initializeCodex,
} from "@repo/harness-codex/server";
import { z } from "zod";
import type { CatalogModel } from "../shared/local-provider-profile";

const pageSchema = z.object({
  data: z.array(
    z.object({
      model: z.string(),
      displayName: z.string(),
      hidden: z.boolean().optional(),
      supportedReasoningEfforts: z.array(
        z.object({ reasoningEffort: z.string() }),
      ),
      additionalSpeedTiers: z.array(z.string()).optional(),
    }),
  ),
  nextCursor: z.string().nullish(),
});
const accountSchema = z.object({
  account: z
    .object({
      type: z.string(),
      email: z.string().max(320).nullish(),
      planType: z.string().max(80).nullish(),
    })
    .nullable(),
});
/** Read account metadata and model pages in the CLI profile's own app-server. */
export async function readCodexCatalog(
  exe: string,
  options: { cwd: string; env: Record<string, string> },
  args: string[],
) {
  const child = spawn(exe, ["app-server", ...args, "--listen", "stdio://"], {
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "ignore"],
  });
  const closed = new Promise<void>((resolve) =>
    child.once("close", () => resolve()),
  );
  const rpc = new CodexStdioTransport({
    input: child.stdin,
    output: child.stdout,
    requestTimeoutMs: 10000,
    onClose: () => {},
    onNotification: () => {},
    onRequest: (request) => request.reject(-32601),
  });
  child.on("error", () => rpc.close());
  try {
    await initializeCodex(rpc, "0.1");
    rpc.notify("initialized");
    const result = accountSchema.safeParse(
      await rpc
        .request("account/read", { refreshToken: false })
        .catch(() => null),
    );
    const account = result.success ? result.data.account : null;
    const models: CatalogModel[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = pageSchema.parse(
        await rpc.request("model/list", { limit: 100, cursor }),
      );
      models.push(
        ...page.data
          .filter((m) => !m.hidden)
          .map((m) => ({
            id: m.model,
            name: m.displayName,
            efforts: m.supportedReasoningEfforts.map((v) => v.reasoningEffort),
            fast: m.additionalSpeedTiers?.includes("fast") ?? false,
          })),
      );
      cursor = page.nextCursor ?? undefined;
      if (cursor && (seen.has(cursor) || seen.size >= 100))
        throw new Error("Invalid model pagination");
      if (cursor) seen.add(cursor);
    } while (cursor);
    return {
      models,
      account:
        account?.type === "chatgpt"
          ? {
              label: account.email ?? "ChatGPT",
              plan: account.planType
                ? account.planType === "prolite"
                  ? "Pro Lite"
                  : account.planType[0]!.toUpperCase() +
                    account.planType.slice(1)
                : null,
            }
          : null,
    };
  } finally {
    rpc.close();
    child.kill("SIGKILL");
    await closed;
  }
}
