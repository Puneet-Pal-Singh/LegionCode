import type { CoreMessage } from "ai";
import { CHAT_MEDIA_LIMITS } from "@repo/chat-media/validation";
import { ValidationError } from "../../domain/errors";
import {
  SUPPORTED_IMAGE_MIME_TYPES,
  isSupportedImageMimeType,
  parseImageDataUrl,
} from "./ImageMessageRedactor";

export interface MultimodalValidationResult {
  messages: CoreMessage[];
}

export function validateMultimodalMessages(
  rawMessages: unknown[] | undefined,
  correlationId: string,
): MultimodalValidationResult {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    throw new ValidationError(
      "Invalid messages: expected non-empty array",
      "INVALID_MESSAGES",
      correlationId,
    );
  }

  const counters = { imageCount: 0, totalImageBytes: 0 };
  for (const message of rawMessages) {
    validateMessage(message, counters, correlationId);
  }

  return {
    messages: rawMessages as CoreMessage[],
  };
}

function validateMessage(
  message: unknown,
  counters: { imageCount: number; totalImageBytes: number },
  correlationId: string,
): void {
  if (!message || typeof message !== "object") {
    throw new ValidationError(
      "Invalid message: expected object",
      "INVALID_MESSAGES",
      correlationId,
    );
  }

  const record = message as Record<string, unknown>;
  if (typeof record.role !== "string") {
    throw new ValidationError(
      "Invalid message: expected role",
      "INVALID_MESSAGES",
      correlationId,
    );
  }

  if (!Array.isArray(record.content)) {
    return;
  }

  for (const part of record.content) {
    validateContentPart(part, record.role, counters, correlationId);
  }
}

function validateContentPart(
  part: unknown,
  role: string,
  counters: { imageCount: number; totalImageBytes: number },
  correlationId: string,
): void {
  if (!part || typeof part !== "object") {
    return;
  }

  const record = part as Record<string, unknown>;
  if (record.type !== "image") {
    return;
  }

  if (role !== "user") {
    throw new ValidationError(
      "Only user messages may include image attachments.",
      "IMAGE_ATTACHMENT_ROLE_UNSUPPORTED",
      correlationId,
    );
  }
  validateImagePart(record, counters, correlationId);
}

function validateImagePart(
  record: Record<string, unknown>,
  counters: { imageCount: number; totalImageBytes: number },
  correlationId: string,
): void {
  if (typeof record.image !== "string") {
    throw new ValidationError(
      "Image attachment must include a data URL.",
      "IMAGE_ATTACHMENT_DATA_URL_INVALID",
      correlationId,
    );
  }

  const mimeType = readMimeType(record);
  if (!mimeType || !isSupportedImageMimeType(mimeType)) {
    throw new ValidationError(
      `Unsupported image MIME type. Supported types: ${SUPPORTED_IMAGE_MIME_TYPES.join(", ")}.`,
      "IMAGE_ATTACHMENT_MIME_UNSUPPORTED",
      correlationId,
    );
  }

  const parsed = parseImageDataUrl(record.image);
  if (!parsed || parsed.mediaType !== mimeType) {
    throw new ValidationError(
      "Image attachment data URL is invalid or does not match mimeType.",
      "IMAGE_ATTACHMENT_DATA_URL_INVALID",
      correlationId,
    );
  }

  counters.imageCount += 1;
  counters.totalImageBytes += parsed.byteSize;
  if (counters.imageCount > CHAT_MEDIA_LIMITS.maxImages) {
    throw new ValidationError(
      `A message can include at most ${CHAT_MEDIA_LIMITS.maxImages} images.`,
      "IMAGE_ATTACHMENT_COUNT_EXCEEDED",
      correlationId,
    );
  }
  if (parsed.byteSize > CHAT_MEDIA_LIMITS.maxImageBytes) {
    throw new ValidationError(
      "Image attachment exceeds the per-image size limit.",
      "IMAGE_ATTACHMENT_TOO_LARGE",
      correlationId,
    );
  }
  if (counters.totalImageBytes > CHAT_MEDIA_LIMITS.maxTotalBytes) {
    throw new ValidationError(
      "Image attachments exceed the total size limit.",
      "IMAGE_ATTACHMENT_TOTAL_TOO_LARGE",
      correlationId,
    );
  }
}

function readMimeType(record: Record<string, unknown>): string | null {
  if (typeof record.mimeType === "string") {
    return record.mimeType.toLowerCase();
  }
  if (typeof record.mediaType === "string") {
    return record.mediaType.toLowerCase();
  }
  return null;
}
