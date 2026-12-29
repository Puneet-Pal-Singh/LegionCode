import {
  AppServerEnvironmentIdSchema, ContentDigestSchema, HarnessModelsResponseSchema,
  HarnessNextSelectionSchema, HarnessSelectionResponseSchema, HarnessStatusResponseSchema,
  HostedWriterSchema, type HostedWriter, type ThreadId,
} from "@repo/platform-protocol";
import { ProviderIdSchema } from "@repo/shared-types";
import { z } from "zod";
import { WriterBaseCommitSchema } from "../parsing/ExecuteRunPayloadSchema";
import { composeHostedHarnessOperations } from "../../integration/app-server/HostedHarnessOperations";
import { projectConnectedCredentials } from "../../integration/app-server/ProviderCredentialOperations";
import { resolveSelection } from "../../integration/app-server/ProviderPreferenceOperations";
import { resolveBrainProviderProductPolicy } from "../../lib/provider-product-policy";
import { createPostgresProviderConfigService } from "../../services/providers/stores/PostgresStoreFactory";
import type { Env } from "../../types/ai";

const reference = z.string().min(1).max(256).refine(value => value === value.trim());
export const writerDispatchSchema = z.object({
  childSessionId: z.string().uuid().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-8[0-9a-f]{3}-[89ab]/u),
  prompt: z.string().refine(value => !!value.trim()),
  environmentId: AppServerEnvironmentIdSchema,
  repository: reference,
  baseCommit: WriterBaseCommitSchema,
  branch: z.string().min(1).refine(value => value === value.trim()),
  target: z.discriminatedUnion("harness", [
    z.object({
      harness: z.literal("native"), providerId: reference, modelId: reference, admissionId: z.string().uuid(),
    }).strict(),
    z.object({
      harness: z.enum(["codex", "claude", "opencode"]), modelId: reference,
      instanceId: reference, connectionId: reference, accountRevision: ContentDigestSchema,
    }).strict(),
  ]),
}).strict();
export type WriterDispatch = z.infer<typeof writerDispatchSchema>;
type Owner = { userId: string; workspaceId: string };
type Native = Extract<WriterDispatch["target"], { harness: "native" }>;

async function checkProvider(env: Env, owner: Owner, target: Native, signal: AbortSignal) {
  const { modelId, admissionId } = target;
  const providerId = ProviderIdSchema.parse(target.providerId);
  const service = createPostgresProviderConfigService(env, owner.userId, owner.workspaceId);
  const cursors = new Set<string>();
  let cursor: string | undefined;
  for (;;) {
    signal.throwIfAborted();
    const page = await service.getDiscoveredModels(providerId, { surface: "picker", view: "all", limit: 200, cursor });
    if (page.providerId !== providerId || page.metadata.status !== "available") throw new Error("Provider unavailable");
    if (page.models.some(model => model.providerId === providerId && model.id === modelId &&
        model.availability === "available")) break;
    cursor = page.page.nextCursor;
    if (!page.page.hasMore || !cursor || cursors.has(cursor)) throw new Error("Model unavailable");
    cursors.add(cursor);
  }
  signal.throwIfAborted();
  const policy = resolveBrainProviderProductPolicy(env);
  const preferences = await service.getPreferences();
  const catalog = await service.getCatalog();
  const { connections } = await service.getConnections();
  const credentials = projectConnectedCredentials(connections,
    { credentialLabels: preferences.credentialLabels ?? {} }, owner, policy);
  const accounts = credentials.filter(item => item.providerId === providerId && !item.deletedAt && item.status === "connected");
  const account = accounts[0];
  if (!account || accounts.length !== 1 || account.admissionId !== admissionId ||
      account.userId !== owner.userId || account.workspaceId !== owner.workspaceId) throw new Error("Account changed");
  const resolved = resolveSelection({ providerId, modelId }, credentials, {
    ...owner, visibleModelIds: preferences.visibleModelIds ?? {}, updatedAt: preferences.updatedAt,
  }, catalog, crypto.randomUUID(), policy);
  if (resolved.providerId !== providerId || resolved.modelId !== modelId ||
      resolved.credentialId !== account.credentialId) throw new Error("Provider selection changed");
}

export function writerTarget(env: Env, request: Request, parent: Owner & { sessionId: string }, input: WriterDispatch) {
  const { userId, workspaceId } = parent;
  const { target, environmentId, childSessionId: sessionId } = input;
  const { harness, modelId } = target;
  const selection = target.harness === "native" ? null : HarnessNextSelectionSchema.parse({
    harness, modelId, instanceId: target.instanceId, connectionId: target.connectionId,
  });
  const writer = HostedWriterSchema.parse({
    parentSessionId: parent.sessionId, label: harness,
    target: target.harness === "native" ? { harness, providerId: target.providerId, modelId } : selection,
  });
  const operations = composeHostedHarnessOperations(request, env, userId, environmentId);
  const placement = { workspaceId, environmentId };
  const capture = { environmentId, selectionRevision: selection ? 1 : 0, selection };
  const matches = (saved: HostedWriter | undefined) => !!saved && saved.parentSessionId === writer.parentSessionId &&
    saved.label === writer.label && JSON.stringify(HostedWriterSchema.parse(saved).target) === JSON.stringify(writer.target);

  async function check() {
    request.signal.throwIfAborted();
    if (target.harness === "native") return checkProvider(env, { userId, workspaceId }, target, request.signal);
    const { instanceId, connectionId } = target;
    const { instances } = HarnessStatusResponseSchema.parse(await operations.status(placement));
    if (!instances.some(item => item.workspaceId === workspaceId && item.environmentId === environmentId &&
        item.harness === harness && item.connectionId === connectionId && item.instanceId === instanceId &&
        item.state === "ready" && item.runtimeVersion && item.protocolVersion && item.capabilities.approvals))
      throw new Error("Writer approvals unavailable");
    request.signal.throwIfAborted();
    const models = HarnessModelsResponseSchema.parse(await operations.models({ ...placement, instanceId, connectionId }));
    if (models.workspaceId !== workspaceId || models.environmentId !== environmentId ||
        models.instanceId !== instanceId || models.connectionId !== connectionId ||
        models.accountRevision !== target.accountRevision || models.availability !== "available" ||
        !models.models.some(item => item.id === modelId && !item.publicFree)) throw new Error("Writer account changed");
  }

  async function select(threadId: ThreadId) {
    const owner = { ...placement, sessionId, threadId };
    const verify = (value: unknown, revision: number) => {
      const saved = HarnessSelectionResponseSchema.parse(value);
      if (saved.workspaceId !== workspaceId || saved.environmentId !== environmentId ||
          saved.sessionId !== sessionId || saved.threadId !== threadId || saved.revision !== revision ||
          JSON.stringify(saved.selection) !== JSON.stringify(revision ? selection : null))
        throw new Error("Writer selection changed");
    };
    verify(await operations.readSelection(owner), 0);
    if (selection) {
      request.signal.throwIfAborted();
      verify(await operations.select({ ...owner, clientCommandId: crypto.randomUUID(), expectedRevision: 0, selection }), 1);
    }
  }
  return { writer, matches, capture, check, select };
}
