import { NativeProviderBindingScopeSchema, type NativeProviderBindingScope } from "@repo/persistence";
import { ChatRequestBodySchema } from "@repo/platform-protocol";
import { verifyHostedHarnessAdmission } from "../../integration/app-server/HostedHarnessAdmission";
import { validateChatImageInput } from "../../services/chat/ChatImageInputPolicy";
import type { Env } from "../../types/ai";
import { UnconfirmedWriter, writerSession } from "./HostedWriterSession";
import { writerDispatchSchema, writerTarget, type WriterDispatch } from "./HostedWriterTarget";

export type { WriterDispatch };

type WriterReceipt = {
  sessionId: string;
  runId: string;
  threadId: string;
  turnId: string;
  runAttemptId: string;
};

/** Internal tool port only. The caller owns fresh approval and derives the child ID
 * from the claimed attempt and approved call. Never accept a browser principal here. */
export async function dispatchHostedWriter(
  env: Env, parent: NativeProviderBindingScope, request: WriterDispatch, signal: AbortSignal,
): Promise<WriterReceipt> {
  signal.throwIfAborted();
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
  let sent = false;
  const cancelled = new Promise<never>((_, reject) => {
    deadline.addEventListener("abort", () => reject(deadline.reason), { once: true });
  });

  async function launch() {
    const claimed = NativeProviderBindingScopeSchema.parse(parent);
    const input = writerDispatchSchema.parse(request);
    const { userId, workspaceId } = claimed;
    const { target, prompt } = input;
    // Local request context for cloud access, cancellation and response headers.
    // No transport, cookies, user-supplied origin or localhost exemption.
    const context = new Request("https://writer.internal/dispatch", { signal: deadline });
    const correlationId = crypto.randomUUID();
    const route = writerTarget(env, context, claimed, input);
    const session = writerSession(env, context, claimed, input, route);
    const { sessionId, runId, clientMessageId } = session;
    const project = await session.authorize();
    await route.check();
    deadline.throwIfAborted();
    const reservation = await session.reserve(correlationId);
    const { identity } = reservation;
    const { threadId, turnId, runAttemptId } = identity;
    await route.select(threadId);
    deadline.throwIfAborted();
    const scope = { userId, workspaceId, sessionId, runId, identity, correlationId };
    const productMode = "ask_always";
    const harnessSelection = await verifyHostedHarnessAdmission({
      env, ...scope, request: context, capture: route.capture, productMode,
    });
    const { submitHostedChat, hostedChatSubmissionResult } = await import("../../integration/app-server/HostedChatSubmission");
    await route.check();
    const { repository, taskId } = await session.authorize(threadId);
    if (project.taskId !== taskId || project.repository.id !== repository.id ||
        project.repository.repoUrl !== repository.repoUrl) throw new Error("Writer project changed");
    const body = ChatRequestBodySchema.parse({
      sessionId, runId, clientMessageId, identity, mode: "build", productMode,
      harnessId: "cloudflare-sandbox", harnessSelection,
      ...(target.harness === "native" ? {
        providerId: target.providerId, modelId: target.modelId, expectedCredentialId: target.admissionId,
      } : { harnessMode: "delegated" }),
      repositoryOwner: repository.owner, repositoryName: repository.name,
      repositoryBaseUrl: repository.repoUrl, repositoryBranch: input.branch,
      messages: [{ id: clientMessageId, role: "user", content: prompt }],
    });
    const imageInput = validateChatImageInput(body, correlationId);
    await reservation.confirm();
    deadline.throwIfAborted();
    sent = true;
    const response = await submitHostedChat(context, { ...scope, body, imageInput, writerBaseCommit: input.baseCommit }, env);
    // The receipt is entirely in the headers. Release the unused stream without
    // buffering events or waiting for a potentially unbounded response body.
    const ack = hostedChatSubmissionResult(response);
    void response.body?.cancel().catch(() => undefined);
    if (!response.ok || ack.runId !== runId || ack.threadId !== threadId ||
        ack.turnId !== turnId || ack.runAttemptId !== runAttemptId) throw new UnconfirmedWriter();
    return { sessionId, runId, threadId, turnId, runAttemptId };
  }

  try {
    return await Promise.race([launch(), cancelled]);
  } catch (error) {
    if (sent || error instanceof UnconfirmedWriter) throw new UnconfirmedWriter();
    signal.throwIfAborted();
    throw new Error("Could not prepare the writer. Check the parent run, project and agent access.");
  }
}
