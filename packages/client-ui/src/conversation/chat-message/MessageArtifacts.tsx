import type { Message } from "@ai-sdk/react";
import { z } from "zod";
import { DocumentCards, type ReplyDocument } from "./DocumentCards.js";
import { ArtifactPreview } from "../ArtifactPreview.js";
import type { ArtifactOpenHandler } from "../artifactOpen.js";

const codeArtifactArgsSchema = z.object({
  path: z.string().optional(),
  content: z.union([
    z.string(),
    z.object({ type: z.literal("r2_ref"), key: z.string().min(1) }).strict(),
  ]).optional(),
});

export function MessageArtifacts({
  message,
  onArtifactOpen,
  loadArtifactContent,
}: {
  message?: Message;
  onArtifactOpen?: ArtifactOpenHandler;
  loadArtifactContent?: (key: string, signal?: AbortSignal) => Promise<string>;
}) {
  const calls = message?.toolInvocations
      ?.filter((invocation) => invocation.toolName === "create_code_artifact")
      .map((invocation) => ({
        toolCallId: invocation.toolCallId,
        args: invocation.args,
        status: invocation.state,
      })) ?? [];

  const documents: ReplyDocument[] = [];
  const previews = calls.map((call, index) => {
      const args = toArtifactArgs(call.args);
      const path = args.path || "untitled";
      const content = args.content;
      if (content === undefined || content === "") return null;
      if (call.status === "result" && typeof content === "string" && /\.(html?|md)$/iu.test(path)) {
        documents.push({ name: path.split(/[\\/]/u).pop() || path, source: content });
        return null;
      }
      return (
        <ArtifactPreview
          key={call.toolCallId || `tool-${index}`}
          title={path}
          content={content}
          loadContent={loadArtifactContent}
          status={call.status}
          onOpen={onArtifactOpen ?? (() => undefined)}
        />
      );
    });
  return <>{previews}{documents.length > 0 && <DocumentCards documents={documents} open={onArtifactOpen} />}</>;
}

function toArtifactArgs(value: unknown): {
  path?: string;
  content?: string | { type: "r2_ref"; key: string };
} {
  const parsed = codeArtifactArgsSchema.safeParse(value);
  return parsed.success ? parsed.data : {};
}
