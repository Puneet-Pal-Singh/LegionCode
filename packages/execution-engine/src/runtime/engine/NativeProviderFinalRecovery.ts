import type {
  ILLMGateway,
  LLMTextRequest,
  LLMTextResponse,
} from "../llm/types.js";

export type NativeProviderFinalRecoveryRequest = Omit<
  LLMTextRequest,
  "tools"
>;

/** Final recovery is plain provider text and deliberately has no tools. */
export function generateNativeProviderFinalRecovery(
  gateway: Pick<ILLMGateway, "generateText">,
  request: NativeProviderFinalRecoveryRequest,
): Promise<LLMTextResponse> {
  return gateway.generateText({ ...request, tools: undefined });
}
