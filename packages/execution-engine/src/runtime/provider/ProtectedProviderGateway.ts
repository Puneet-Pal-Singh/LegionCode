import { createHash } from "node:crypto";
import { RunIdSchema, TurnIdSchema } from "@repo/platform-protocol";
import { ProviderIdSchema } from "@repo/shared-types";
import type { ILLMGateway, LLMTextRequest, LLMTextResponse } from "../llm/types.js";
import { normalizeProviderTextResponse } from "../llm/ProviderTextResponse.js";
import { LegacyProviderTranscriptPartNormalizer } from "../llm/TranscriptPartNormalizer.js";
import { ProviderError, type GenerationResult } from "./base/ProviderAdapter.js";
import {
  createProtectedProviderAdapter,
  type ProtectedProviderInferenceOptions,
} from "./ProtectedProviderInference.js";

const CHILD_RESPONSES_ENDPOINT = "https://api.openai.com/v1/responses";
const MAX_CHILD_PROVIDER_REQUEST_BYTES = 16 * 1024 * 1024;
const CHILD_SPAWN_TOOL = "subagent_spawn";
const CHILD_WAIT_TOOL = "subagent_wait";

export type ProtectedProviderGatewayOptions = Omit<
  ProtectedProviderInferenceOptions,
  "providerId"
> & { readonly providerId: string };

type ChildProviderLookup = { requestId: string; fingerprint: string };
type ChildProviderDispatch = ChildProviderLookup & { dispatchToken: string };
type ChildWaitScope = { runId: string; turnId: string; runAttemptId: string; rootEpoch: string };
type DurableChildProviderResult = {
  output: string;
  /** Supplied only by custody after verifying the exact completed wait and its reserved artifact. */
  waitCarrier?: {
    scope: ChildWaitScope;
    artifactId: string;
    toolCallId: string;
    startedEventId: string;
    completedEventId: string;
  };
  input: {
    order: number;
    status: "completed" | "failed" | "interrupted";
    binding: {
      parent: Omit<ChildWaitScope, "rootEpoch">;
      rootEpoch: string;
      parentToolCallId?: string;
      parentToolStartedEventId?: string;
    };
    artifact: { artifactId: string; terminalEventId: string; sha256: string; byteLength: number };
  };
};

/** A caller binds the SQLite methods to one admitted root and its root epoch. */
export interface ProtectedChildProviderCustody extends Readonly<ChildWaitScope> {
  previewProviderInputs(requestId: string): Promise<{
    receipt: { state: string } | null;
    results: readonly DurableChildProviderResult[];
  }>;
  prepareProviderRequest(input: ChildProviderLookup & { inputIds: string[] }): Promise<unknown>;
  dispatchProviderRequest(input: ChildProviderLookup): Promise<{ dispatchToken: string | null }>;
  settleProviderRequest(input: ChildProviderDispatch & { responseJson: string }): Promise<{
    requestId: string;
    fingerprint: string;
    state: string;
    evidence?: { byteLength: number; sha256: string };
  }>;
  markProviderRequestAmbiguous(input: ChildProviderDispatch): Promise<unknown>;
}

export interface ProtectedProviderGateway extends Pick<ILLMGateway, "generateText"> {
  generateChildResultText(
    request: LLMTextRequest,
    custody: ProtectedChildProviderCustody,
    readRegisteredProviderCallId: (canonicalCallId: string) => string | undefined,
  ): Promise<LLMTextResponse | undefined>;
}

/** Trusted runtime bridge; pricing, stepping and lifecycle remain with their existing owners. */
export function createProtectedProviderGateway(
  options: ProtectedProviderGatewayOptions,
): ProtectedProviderGateway {
  const providerId = ProviderIdSchema.safeParse(options.providerId);
  if (!providerId.success) {
    throw new ProviderError(
      "native",
      "Selected provider is unavailable",
      undefined,
      {
        code: "INVALID_PROVIDER_CONFIGURATION",
        retryable: false,
      },
    );
  }
  const adapter = createProtectedProviderAdapter({
    ...options,
    providerId: providerId.data,
  });
  const normalizer = new LegacyProviderTranscriptPartNormalizer();
  function readIdentity(request: LLMTextRequest) {
    const runId = RunIdSchema.safeParse(request.context.runId);
    const turnId = TurnIdSchema.safeParse(request.context.turnId);
    if (
      !runId.success ||
      !turnId.success ||
      (request.providerId !== undefined && request.providerId !== adapter.provider) ||
      (request.runtimeModelId !== undefined && !adapter.supportsModel(request.runtimeModelId))
    ) {
      throw new ProviderError(
        adapter.provider,
        "Native inference requires its explicit run, turn and selected provider",
        undefined,
        { code: "INVALID_PROVIDER_CONFIGURATION", retryable: false },
      );
    }
    return { runId: runId.data, turnId: turnId.data };
  }
  function normalize(
    result: GenerationResult,
    phase: LLMTextRequest["context"]["phase"],
    identity: ReturnType<typeof readIdentity>,
  ) {
    return normalizeProviderTextResponse({
      result: {
        text: result.content,
        usage: result.usage,
        finishReason: result.finishReason,
        toolCalls: result.toolCalls,
        transcriptParts: result.transcriptParts,
      },
      ...identity,
      providerId: adapter.provider,
      outputIntent: phase === "synthesis" ? "final" : "intermediate",
      normalizer,
    });
  }
  return {
    async generateText(request) {
      const identity = readIdentity(request);
      return normalize(await adapter.generate(generationParams(request)), request.context.phase, identity);
    },
    async generateChildResultText(request, custody, readRegisteredProviderCallId) {
      const identity = readIdentity(request);
      const requestId = request.context.idempotencyKey;
      const phase = request.context.phase;
      const params = generationParams(request);
      const { signal } = params;
      if (
        !requestId || !signal || identity.runId !== custody.runId || identity.turnId !== custody.turnId ||
        (phase !== "task" && phase !== "synthesis") || (phase === "synthesis" && params.tools) ||
        adapter.provider !== "openai"
      ) {
        throw invalidChildProviderRequest();
      }
      let dispatch: ChildProviderDispatch | undefined;
      let settled = false;
      try {
        signal?.throwIfAborted();
        const { receipt, results } = await custody.previewProviderInputs(requestId);
        if (receipt && receipt.state !== "prepared") {
          throw invalidChildProviderRequest();
        }
        const hasWaitCarrier = readChildResultContext(params.messages);
        if (!receipt && !hasWaitCarrier) {
          return undefined;
        }
        if (!hasWaitCarrier || results.length === 0) throw invalidChildProviderRequest();
        const result = await adapter.generateBoundResponses(params, async ({ endpoint, serializedBody }) => {
          if (endpoint !== CHILD_RESPONSES_ENDPOINT || Buffer.byteLength(serializedBody, "utf8") > MAX_CHILD_PROVIDER_REQUEST_BYTES) {
            throw invalidChildProviderRequest();
          }
          const manifest = verifyChildResultManifest(serializedBody, results, custody, readRegisteredProviderCallId);
          const fingerprint = sha256(JSON.stringify({
            version: 1, transport: "openai-responses", provider: adapter.provider,
            phase, endpoint, requestSha256: sha256(serializedBody), manifest,
          }));
          const lookup = { requestId, fingerprint };
          signal?.throwIfAborted();
          await custody.prepareProviderRequest({ ...lookup, inputIds: manifest.map(({ artifactId }) => artifactId) });
          signal?.throwIfAborted();
          const { dispatchToken } = await custody.dispatchProviderRequest(lookup);
          if (!dispatchToken) throw invalidChildProviderRequest();
          dispatch = { ...lookup, dispatchToken };
        });
        if (!dispatch) throw invalidChildProviderRequest();
        const { raw: _raw, ...usage } = result.usage;
        const response = normalize({ ...result, usage }, phase, identity);
        const responseJson = JSON.stringify(response);
        const applied = await custody.settleProviderRequest({ ...dispatch, responseJson });
        if (
          applied.state !== "settled" || applied.requestId !== dispatch.requestId ||
          applied.fingerprint !== dispatch.fingerprint ||
          applied.evidence?.byteLength !== Buffer.byteLength(responseJson, "utf8") ||
          applied.evidence?.sha256 !== sha256(responseJson)
        ) throw invalidChildProviderRequest();
        settled = true;
        signal?.throwIfAborted();
        return response;
      } catch {
        if (dispatch && !settled) {
          // A failed CAS leaves the durable in-flight receipt blocking later dispatch.
          await custody.markProviderRequestAmbiguous(dispatch).catch(() => undefined);
        }
        if (signal?.aborted) signal.throwIfAborted();
        // Bound failures remain private, including transport errors and custody details.
        throw invalidChildProviderRequest();
      }
    },
  };
}

function generationParams(request: LLMTextRequest) {
  const { messages, system, tools, model, temperature, reasoningEffort, signal } = request;
  return { messages, system, tools, model, temperature, reasoningEffort, signal };
}

function readChildResultContext(messages: LLMTextRequest["messages"]): boolean {
  let hasWaitCarrier = false;
  const declaredSpawnIds = new Set<string>();
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type === "tool-call" && part.toolName === CHILD_SPAWN_TOOL) declaredSpawnIds.add(part.toolCallId);
    }
  }

  const spawnCallIds = new Set<string>();
  const spawnOutputs = new Set<string>();
  const waitCallIds = new Set<string>();
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue;
    for (const part of message.content) {
      if (part.type !== "tool-call" && part.type !== "tool-result") continue;
      if (part.toolName === CHILD_WAIT_TOOL || waitCallIds.has(part.toolCallId)) hasWaitCarrier = true;
      if (part.type === "tool-call") {
        if (part.toolName === CHILD_WAIT_TOOL) waitCallIds.add(part.toolCallId);
        if (part.toolName === CHILD_SPAWN_TOOL || declaredSpawnIds.has(part.toolCallId)) {
          if (part.toolName !== CHILD_SPAWN_TOOL || spawnCallIds.has(part.toolCallId)) throw invalidChildProviderRequest();
          spawnCallIds.add(part.toolCallId);
        }
      } else if (part.toolName === CHILD_SPAWN_TOOL || declaredSpawnIds.has(part.toolCallId)) {
        if (!spawnCallIds.has(part.toolCallId) || spawnOutputs.has(part.toolCallId) || isChildResultEnvelope(part.result)) {
          throw invalidChildProviderRequest();
        }
        spawnOutputs.add(part.toolCallId);
      }
    }
  }
  if (spawnCallIds.size !== spawnOutputs.size) throw invalidChildProviderRequest();
  return hasWaitCarrier;
}

function isChildResultEnvelope(value: unknown): boolean {
  if (typeof value === "string") {
    if (!value.trimStart().startsWith("{")) return false;
    if (Buffer.byteLength(value, "utf8") > MAX_CHILD_PROVIDER_REQUEST_BYTES) throw invalidChildProviderRequest();
    try {
      value = JSON.parse(value);
    } catch {
      return false;
    }
  }
  return typeof value === "object" && value !== null && "status" in value && "output" in value &&
    (value.status === "completed" || value.status === "failed" || value.status === "interrupted");
}

function verifyChildResultManifest(
  serializedBody: string,
  results: readonly DurableChildProviderResult[],
  scope: ChildWaitScope,
  readRegisteredProviderCallId: (canonicalCallId: string) => string | undefined,
) {
  const body = JSON.parse(serializedBody) as { input: Array<Record<string, unknown>> };
  const waitCalls = body.input.filter((part) => part.type === "function_call" && part.name === CHILD_WAIT_TOOL);
  // Historical results need their own receipt-backed projection before they can
  // accompany a newly claimed result. This lane only accepts the selected set.
  if (waitCalls.length === 0 || waitCalls.length > results.length) throw invalidChildProviderRequest();
  const precedingCalls = new Set<unknown>();
  for (const part of body.input) {
    if (part.type === "function_call") precedingCalls.add(part.call_id);
    if (part.type === "function_call_output" && !precedingCalls.delete(part.call_id)) {
      throw invalidChildProviderRequest();
    }
  }
  let previousOutput = -1;
  return results.slice(0, waitCalls.length).map(({ input, output, waitCarrier }) => {
    const { parentToolCallId, parentToolStartedEventId } = input.binding;
    const { artifact } = input;
    if (!parentToolCallId || !parentToolStartedEventId || !waitCarrier ||
        !isSameChildWaitScope(waitCarrier.scope, scope) ||
        !isSameChildWaitScope({ ...input.binding.parent, rootEpoch: input.binding.rootEpoch }, scope) ||
        waitCarrier.artifactId !== artifact.artifactId || waitCarrier.toolCallId === parentToolCallId ||
        waitCarrier.startedEventId === parentToolStartedEventId || waitCarrier.startedEventId === waitCarrier.completedEventId) {
      throw invalidChildProviderRequest();
    }
    const providerCallId = readRegisteredProviderCallId(waitCarrier.toolCallId);
    const items = body.input.filter((part) => part.call_id === providerCallId);
    const [call, result] = items;
    if (!providerCallId || items.length !== 2 ||
        call?.type !== "function_call" || call.name !== CHILD_WAIT_TOOL ||
        result?.type !== "function_call_output" || result.output !== JSON.stringify({ status: input.status, output }) ||
        Buffer.byteLength(output) !== artifact.byteLength || sha256(output) !== artifact.sha256) {
      throw invalidChildProviderRequest();
    }
    const outputIndex = body.input.indexOf(result);
    if (outputIndex <= previousOutput) throw invalidChildProviderRequest();
    previousOutput = outputIndex;
    return { ...artifact, order: input.order, status: input.status, parentToolCallId, parentToolStartedEventId, waitCarrier, providerCallId };
  });
}

function isSameChildWaitScope(left: ChildWaitScope, right: ChildWaitScope) {
  return left.runId === right.runId && left.turnId === right.turnId &&
    left.runAttemptId === right.runAttemptId && left.rootEpoch === right.rootEpoch;
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function invalidChildProviderRequest() {
  return new ProviderError("native", "Child result provider request could not be authorized or reconciled", undefined,
    { code: "INVALID_PROVIDER_CONFIGURATION", retryable: false });
}
