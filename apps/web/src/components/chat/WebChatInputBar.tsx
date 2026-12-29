import { useEffect, useCallback, useContext, useState } from "react";
import { McpAccount } from "../mcp/account";
import { McpDialog } from "../mcp/McpDialog";
import type { ProviderId } from "@repo/shared-types";
import { ChatInputBar, type ChatInputBarProps, type SetupLaunch } from "@legioncode/client-ui";
import { useComposerPreferences } from "../../lib/composer-preferences";
import { useWebComposerProviderControls } from "./useWebComposerProviderControls.js";

type WebChatInputBarProps = Omit<
  ChatInputBarProps,
  | "renderModelPicker"
  | "providerNotice"
  | "providerQuota"
  | "showContextWindowUsage"
> & {
  setupLaunch?: SetupLaunch;
  requireProvider?: boolean;
  runId?: string;
  hasMessages?: boolean;
  onModelSelect?: (providerId: ProviderId, modelId: string) => void;
};

export function WebChatInputBar({
  setupLaunch,
  requireProvider,
  runId,
  hasMessages,
  onModelSelect,
  repoTree,
  repoTreeError,
  ...props
}: WebChatInputBarProps) {
  const account = useContext(McpAccount);
  const [mcp, openMcp] = useState<{ session: string; serverId?: string; tool?: string } | null>(null);
  // Typing a command never contacts a server. Select the endpoint first,
  // then explicitly load and approve its operation in the existing dialog.
  const servers = account?.servers;
  const checkedTools = account?.checkedTools;
  const listServers = useCallback(async () => (servers ?? []).filter(s => s.enabled).flatMap(s => {
    const known = checkedTools?.get(s.id) ?? [];
    return [
      { server: s.name, revision: s.id, tool: "*", description: "Browse tools, prompts and resources" },
      ...known.map(t => ({ server: s.name, revision: s.id, tool: t.name, description: t.description ?? "" })),
    ];
  }), [servers, checkedTools]);
  if (mcp && (props.isHidden || props.viewActive === false || mcp.session !== props.sessionId)) {
    openMcp(null);
  }
  // Hosted chats can reference a checked-out skill file. Personal Desktop skills stay local.
  const repositorySkills = useCallback(async () => {
    if (repoTreeError) throw new Error("Repository tree unavailable");
    return (repoTree ?? []).flatMap(({ path, type }) => {
      if (type === "tree") return [];
      const match = /^\.(?:legioncode|agents|claude|opencode|codex|config\/opencode)\/skills\/([a-zA-Z0-9_][a-zA-Z0-9._-]{0,127})\/SKILL\.md$/.exec(path);
      if (!match) return [];
      return [{ name: match[1]!, source: path, scope: "project", description: path, reference: "@" + path }];
    });
  }, [repoTree, repoTreeError]);
  const preferences = useComposerPreferences();
  const { openProviderSettings, loadingCloudProviders, readyForSetup, hasProviderConnection, ...providerControls } = useWebComposerProviderControls({
    runId,
    sessionId: props.sessionId,
    hasMessages,
    onModelSelect,
    isComposerActiveRun: Boolean(props.isLoading || props.canStop),
    isComposerAvailable: !props.isHidden || Boolean(props.isLoading || props.canStop),
  });
  const needsProvider = requireProvider && !hasProviderConnection;
  const { input, onSubmit, submissionUnavailableReason } = props;
  useEffect(() => {
    if (!setupLaunch || !readyForSetup || needsProvider || hasMessages || submissionUnavailableReason) return;
    if (setupLaunch.claim(input)) void onSubmit();
  }, [setupLaunch, readyForSetup, needsProvider, hasMessages, submissionUnavailableReason, input, onSubmit]);
  const inputBar = (
    <ChatInputBar
      {...props}
      {...providerControls}
      cloudSkillsEnabled
      setupRequest={setupLaunch?.matches(input)}
      repoTree={repoTree}
      repoTreeError={repoTreeError}
      loadSkills={props.loadSkills ?? (repoTree?.length || repoTreeError ? repositorySkills : undefined)}
      onOpenMcp={() => openMcp({ session: props.sessionId })}
      loadMcpTools={servers?.some(s => s.enabled) ? listServers : undefined}
      onAttachMcpTool={({ revision, tool }) => openMcp({ session: props.sessionId, serverId: revision, tool })}
      composerCommands={[
        ...(providerControls.composerCommands ?? []),
        ...(props.composerCommands ?? []),
        ...(props.onCompact && props.contextBudget && props.contextBudget.utilizationPercent >= props.contextBudget.warningThresholdPercent
          ? [{ name: "compact", description: "Compact the active conversation", run: props.onCompact }] : []),
        ...(props.onContextOpen ? [{ name: "usage-limits", description: "Show usage and context limits", run: props.onContextOpen }] : []),
      ]}
      submissionUnavailableReason={props.submissionUnavailableReason ?? (needsProvider
        ? "Connect a provider to start." : undefined)}
      showSubmissionUnavailableNotice={props.showSubmissionUnavailableNotice ?? !needsProvider}
      composerPreferences={preferences}
      showContextWindowUsage={preferences.showContextWindowUsage}
    />
  );
  return (
    <>
      {setupLaunch && !loadingCloudProviders && !hasMessages && !readyForSetup && !props.isHidden &&
        <div className="mb-3 flex flex-wrap items-center justify-center gap-2 text-sm text-zinc-400">
          {needsProvider ? <>Connect a provider to start setup.
            <button type="button" className="rounded-full bg-white px-3 py-1 text-zinc-900" onClick={openProviderSettings}>Connect provider</button>
          </> : "Choose a model below to start setup."}
        </div>}
      {inputBar}
      {!props.isHidden && mcp && mcp.session === props.sessionId && (
        <McpDialog key={props.sessionId} serverId={mcp.serverId} tool={mcp.tool} close={() => openMcp(null)} attach={context => {
          props.onChange(props.input ? props.input + "\n\n" + context : context);
          openMcp(null);
        }} />
      )}
    </>
  );
}
