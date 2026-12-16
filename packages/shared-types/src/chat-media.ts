import type { BYOKDiscoveredProviderModel } from "./byok/model-discovery.js";

export {
  CHAT_MEDIA_IMAGE_TYPES,
  ChatMediaImageTypeSchema,
  ChatImageAttachmentRefSchema,
} from "@repo/platform-protocol";
export type {
  ChatMediaImageType,
  ChatImageAttachmentRef,
} from "@repo/platform-protocol";

// Explicit input modalities take precedence over the general vision flag.
// An absent declaration stays unknown so admission can reject it explicitly.
export function resolveImageInputSupport(
  model: Pick<BYOKDiscoveredProviderModel, "inputModalities" | "capabilities"> | undefined,
): boolean | undefined {
  return model?.inputModalities?.image ?? model?.capabilities?.supportsVision;
}
