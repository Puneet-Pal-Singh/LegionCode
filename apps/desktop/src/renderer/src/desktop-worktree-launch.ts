import type { AppServerClient, LocalTurnConfiguration, LocalTurnConfigurationOptions } from "@legioncode/sdk";
import type { HarnessSelectionResponse, LocalWorkspaceGrant, Thread } from "@repo/platform-protocol";
import type { LocalDelegationJob } from "./DesktopLocalDelegation";
import type { DesktopComposerDraftValue } from "./useDesktopComposerDraft";
import { WorktreeBlocked, worktreeIntent, worktreeTask, type WorktreeOrigin } from "./desktop-worktree-intent";

type Provider = NonNullable<Awaited<ReturnType<AppServerClient["getProviderSelection"]>>>;
export type WorktreeJob = LocalDelegationJob & {
  prepare?: (child: Thread, grant: LocalWorkspaceGrant) => Promise<void>;
};
export interface WorktreeLaunch {
  grant: LocalWorkspaceGrant;
  parent?: WorktreeOrigin;
  create(job: WorktreeJob): Promise<void>;
  current(): boolean;
}

interface Send {
  launch: WorktreeLaunch | undefined;
  client: AppServerClient;
  thread: Thread;
  draft: DesktopComposerDraftValue;
  readDraft(): DesktopComposerDraftValue;
  prompt: string;
  textOnly: boolean;
  configuration: LocalTurnConfiguration;
  options: LocalTurnConfigurationOptions | null;
  agent: HarnessSelectionResponse;
  provider?: Provider;
  submit(task: string, configuration: LocalTurnConfiguration, provider: Provider): Promise<boolean>;
}

async function verify(client: AppServerClient, thread: Thread, grant: LocalWorkspaceGrant,
  environmentId: string, provider: Provider, child: boolean) {
  const { workspaceId, id: threadId } = thread;
  const [route, status, saved, chat] = await Promise.all([
    client.getProviderSelection(),
    window.desktop.credential({ operation: "status", providerId: provider.providerId }),
    client.readHarnessSelection({ workspaceId, threadId, sessionId: threadId, environmentId }),
    client.getThread(threadId),
  ]);
  // Native admission pins the exact protected credential reference. The
  // renderer can check availability but must never receive that reference.
  if (route?.providerId !== provider.providerId || route.modelId !== provider.modelId ||
      !("status" in status) || status.status !== "present" || status.providerId !== provider.providerId)
    throw new WorktreeBlocked("Reconnect the selected provider and check the model before sending.");
  if (saved.selection !== null || saved.workspaceId !== workspaceId || saved.environmentId !== environmentId ||
      saved.threadId !== threadId || saved.sessionId !== threadId || chat.workspaceId !== workspaceId ||
      chat.id !== threadId || chat.userId !== thread.userId || chat.status !== "active" || chat.activeRunId ||
      (child && (chat.activeLeafItemId || chat.lastTerminalTurnId)))
    throw new WorktreeBlocked("The chat or agent changed. Check saved history before sending.");
  await verifyGrant(client, workspaceId, grant);
  return saved.revision;
}

async function verifyGrant(client: AppServerClient, workspaceId: Thread["workspaceId"], grant: LocalWorkspaceGrant) {
  const live = await client.getWorkspaceGrant();
  if (!live || live.workspaceId !== workspaceId || grant.workspaceId !== workspaceId ||
      live.grantedAt !== grant.grantedAt || live.readiness !== "ready" || !live.capabilities.includes("git") ||
      !grant.repositoryIdentity || live.repositoryIdentity !== grant.repositoryIdentity || live.branch !== grant.branch)
    throw new WorktreeBlocked("Project access changed. Reopen the original chat before sending.");
}

export async function sendWorktree(input: Send): Promise<boolean> {
  const { launch, client, thread, agent, provider, configuration, options, draft, readDraft } = input;
  const task = worktreeTask(draft.input);
  if (!launch || !options?.modes.includes("build") || configuration.mode !== "build" ||
      !(options.productModesByMode?.build ?? options.productModes).includes("ask_always"))
    throw new WorktreeBlocked("Use /worktree in an idle local Build chat with Git and Ask Always available.");
  if (agent.selection !== null || !provider || draft.harnessChoice)
    throw new WorktreeBlocked("Select Native and a connected provider model for this worktree.");
  if (!input.textOnly || draft.input !== input.prompt || draft.goal || draft.mcpTools ||
      configuration.contextAction || configuration.mcpTools)
    throw new WorktreeBlocked("Send a plain text task without attachments, goals, tools or context changes.");
  const { grant, parent } = launch;
  const { environmentId } = agent;
  const current = () => {
    if (!launch.current() || readDraft() !== draft)
      throw new WorktreeBlocked("The draft or target changed. Review it before sending.");
  };
  const target = (chat: Thread, workspace: LocalWorkspaceGrant, revision: number) => [
    environmentId, chat.workspaceId, chat.id, workspace.grantedAt, workspace.repositoryIdentity,
    workspace.branch, revision, provider.providerId, provider.modelId,
  ];
  const intent = await worktreeIntent(parent ?? thread, task, thread.userId);
  if (!parent) await intent.check();
  current();
  const revision = await verify(client, thread, grant, environmentId, provider, Boolean(parent));
  current();
  if (revision !== agent.revision) throw new WorktreeBlocked("Review the current Native selection before sending.");
  if (!parent) {
    await launch.create({
      parent: thread, task, readDraft,
      async prepare(child, workspace) {
        const childRevision = await verify(client, child, workspace, environmentId, provider, true);
        await intent.prepare(target(child, workspace, childRevision));
      },
    });
    return false; // Keep the origin draft. Only the child's Send authorizes execution.
  }
  if (configuration.productMode !== "ask_always")
    throw new WorktreeBlocked("Select Ask Always to confirm the worktree task.");
  const restore = await intent.claim(target(thread, grant, revision));
  try {
    await verifyGrant(client, thread.workspaceId, grant);
    current();
  } catch (error) {
    await restore();
    throw error;
  }
  // Never release a claim on a timeout or a missing/mismatched receipt.
  const accepted = await input.submit(task, { ...configuration, mode: "build", productMode: "ask_always", mcpTools: [] }, provider);
  if (!accepted) throw new WorktreeBlocked("Launch unconfirmed. Check this chat’s saved history before continuing.");
  return true;
}
