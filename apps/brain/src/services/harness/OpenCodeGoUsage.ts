import { ProtocolTimestampSchema, type HarnessOpenCodeGoQuotaResponse } from "@repo/platform-protocol";
import { z } from "zod";

const usageEndpoint = "https://opencode.ai/inference/go/v1/usage";
const usageSource = "opencode_go_usage";
const maxResponseBytes = 8192;
const timeoutMs = 3000;

const meter = z.object({
  status: z.enum(["ok", "rate-limited"]),
  percent: z.number().int().min(0).max(100),
  resetsAt: ProtocolTimestampSchema,
});
const usageResponse = z.object({
  usage: z.object({ rolling: meter, weekly: meter, monthly: meter }),
});
const entitlementError = z.object({
  type: z.literal("error"),
  error: z.object({ type: z.literal("EntitlementError") }),
});
const meterLabels = {
  rolling: "5-hour",
  weekly: "Weekly",
  monthly: "Monthly",
} as const;

type UsageResult = Pick<HarnessOpenCodeGoQuotaResponse, "outcome" | "quota">;

/** Observation of the selected key's allowance, never its per-request payer. */
export async function readOpenCodeGoUsage(
  apiKey: string,
  signal: AbortSignal,
): Promise<UsageResult> {
  signal.throwIfAborted();
  try {
    const response = await fetch(usageEndpoint, {
      method: "GET",
      headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (response.status !== 200 && response.status !== 403) {
      void response.body?.cancel().catch(() => undefined);
      return unverified(response.status === 401 ? "key_rejected" : "unavailable");
    }
    const payload = await readBoundedJson(response);
    signal.throwIfAborted();
    if (response.status === 403)
      return unverified(entitlementError.safeParse(payload).success ? "no_entitlement" : "unavailable");

    const parsed = usageResponse.safeParse(payload);
    if (!parsed.success) return unverified("unavailable");
    return {
      outcome: "verified",
      quota: {
        scope: "account",
        state: "fresh",
        checkedAt: new Date().toISOString(),
        source: usageSource,
        windows: (["rolling", "weekly", "monthly"] as const).map((bucketId) => ({
          bucketId,
          label: meterLabels[bucketId],
          utilizationPercent: parsed.data.usage[bucketId].percent,
          resetsAt: parsed.data.usage[bucketId].resetsAt,
          remaining: null,
          limit: null,
          unit: null,
        })),
      },
    };
  } catch {
    signal.throwIfAborted();
    return unverified("unavailable");
  }
}

function unverified(outcome: Exclude<UsageResult["outcome"], "verified">): UsageResult {
  return {
    outcome,
    quota: {
      scope: "account",
      state: "unavailable",
      checkedAt: new Date().toISOString(),
      source: usageSource,
      windows: null,
    },
  };
}

async function readBoundedJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const bytes = new Uint8Array(maxResponseBytes);
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.byteLength > bytes.length - length) {
        void reader.cancel().catch(() => undefined);
        return undefined;
      }
      bytes.set(value, length);
      length += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
}
