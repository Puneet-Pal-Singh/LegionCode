import { CHAT_MEDIA_IMAGE_TYPES, type ChatMediaImageType } from "@repo/platform-protocol";
import {
  CHAT_MEDIA_LIMITS,
  normalizeAttachmentName,
  sniffImageMediaType,
  validateImageDimensions,
} from "@repo/chat-media/validation";
import { DEFAULT_CHAT_IMAGE_SETTINGS } from "@repo/chat-media/settings";

export const CHAT_IMAGE_MIME_TYPES = CHAT_MEDIA_IMAGE_TYPES;
export type ChatImageMimeType = ChatMediaImageType;
const CHAT_IMAGE_MIME_TYPE_SET = new Set<string>(CHAT_IMAGE_MIME_TYPES);

export interface ChatImageAttachment {
  id: string;
  name: string;
  mediaType: ChatImageMimeType;
  dataUrl: string;
  previewUrl: string;
  byteSize: number;
  source: "paste" | "upload";
}

export interface ChatSubmitAttachments {
  imageAttachments: ChatImageAttachment[];
}

export type ChatUserContent =
  | string
  | Array<
      | { type: "text"; text: string }
      | {
          type: "image";
          image: string;
          mimeType: string;
          name: string;
        }
    >;

export interface ChatAppendMessage {
  id?: string;
  role: "user";
  content: ChatUserContent;
  imageMetadata?: ReturnType<typeof toRedactedImageMetadata>;
}

export function buildChatAppendMessage(
  text: string,
  imageAttachments: ChatImageAttachment[],
): ChatAppendMessage {
  if (imageAttachments.length === 0) {
    return { role: "user", content: text };
  }
  return {
    role: "user",
    content: [
      {
        type: "text",
        text: text || "Analyze the attached image(s).",
      },
      ...toImageParts(imageAttachments),
    ],
    imageMetadata: toRedactedImageMetadata(imageAttachments),
  };
}

export function isChatImageMimeType(value: string): value is ChatImageMimeType {
  return CHAT_IMAGE_MIME_TYPE_SET.has(value);
}

export function validateNextImageAttachment(input: {
  file: File;
  existingAttachments: ChatImageAttachment[];
}): string | null {
  if (!input.file.size) return "This file is empty. Choose another image.";
  if (input.file.type && !isChatImageMimeType(input.file.type)) {
    return "Only PNG, JPEG, WebP, and GIF images can be attached.";
  }
  if (input.file.size > CHAT_MEDIA_LIMITS.maxImageBytes) {
    return `Each image must be ${formatAttachmentSize(CHAT_MEDIA_LIMITS.maxImageBytes)} or smaller.`;
  }
  if (input.existingAttachments.length >= CHAT_MEDIA_LIMITS.maxImages) {
    return `A message can include at most ${CHAT_MEDIA_LIMITS.maxImages} images.`;
  }
  const totalBytes = input.existingAttachments.reduce(
    (sum, attachment) => sum + attachment.byteSize,
    input.file.size,
  );
  if (totalBytes > CHAT_MEDIA_LIMITS.maxTotalBytes) {
    return `Attached images must be ${formatAttachmentSize(CHAT_MEDIA_LIMITS.maxTotalBytes)} or smaller in total.`;
  }
  return null;
}

export async function createChatImageAttachment(
  file: File,
  source: "paste" | "upload",
): Promise<ChatImageAttachment> {
  const error = validateNextImageAttachment({ file, existingAttachments: [] });
  if (error) throw new Error(error);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mediaType = sniffImageMediaType(bytes);
  const name = normalizeAttachmentName(file.name);
  if (!mediaType || (file.type && mediaType !== file.type)) {
    throw new Error(`${name} is not a valid PNG, JPEG, WebP or GIF image.`);
  }
  validateImageDimensions(bytes, mediaType, DEFAULT_CHAT_IMAGE_SETTINGS.maxDecodedPixels);
  // Some clipboard and drag sources omit MIME. Use the verified signature,
  // keeping the original bytes intact for authenticated storage.
  const image = file.type ? file : file.slice(0, file.size, mediaType);
  const previewUrl = URL.createObjectURL(image);
  try {
    await checkPreview(previewUrl, name);
    return {
      id: crypto.randomUUID(),
      name,
      mediaType,
      dataUrl: await readFileAsDataUrl(image),
      previewUrl,
      byteSize: file.size,
      source,
    };
  } catch (cause) {
    URL.revokeObjectURL(previewUrl);
    throw cause;
  }
}

async function checkPreview(src: string, name: string): Promise<void> {
  const preview = new Image();
  preview.src = src;
  try {
    await preview.decode();
  } catch {
    throw new Error(`${name} could not be opened. Try exporting it again.`);
  }
}

export function toImageParts(attachments: ChatImageAttachment[]): Array<{
  type: "image";
  image: string;
  mimeType: ChatImageMimeType;
  name: string;
}> {
  return attachments.map((attachment) => ({
    type: "image",
    image: attachment.dataUrl,
    mimeType: attachment.mediaType,
    name: attachment.name,
  }));
}

export function toRedactedImageMetadata(
  attachments: ChatImageAttachment[],
): Array<{
  id: string;
  name: string;
  mediaType: ChatImageMimeType;
  byteSize: number;
  source: "paste" | "upload";
}> {
  return attachments.map((attachment) => ({
    id: attachment.id,
    name: attachment.name,
    mediaType: attachment.mediaType,
    byteSize: attachment.byteSize,
    source: attachment.source,
  }));
}

export function formatAttachmentSize(byteSize: number): string {
  if (byteSize < 1024) {
    return `${byteSize} B`;
  }
  if (byteSize < 1024 * 1024) {
    return `${Math.round(byteSize / 1024)} KB`;
  }
  const megabytes = byteSize / (1024 * 1024);
  return Number.isInteger(megabytes)
    ? `${megabytes} MB`
    : `${megabytes.toFixed(1)} MB`;
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
        return;
      }
      reject(new Error("Image attachment could not be read."));
    };
    reader.onerror = () => reject(new Error("Image attachment could not be read."));
    reader.onabort = () => reject(new Error("Image attachment read was aborted."));
    reader.readAsDataURL(file);
  });
}
