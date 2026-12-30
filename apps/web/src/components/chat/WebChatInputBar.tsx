import { useLayoutEffect, useRef, useEffect, useCallback, useContext, useState } from "react";
import { McpAccount } from "../mcp/account";
import { McpDialog } from "../mcp/McpDialog";
import type { ProviderId } from "@repo/shared-types";
import { useHostedLead } from "../../hooks/useHostedLead";
import { HarnessSelection, harnessCatalog, ChatInputBar, type ChatInputBarProps, type SetupLaunch } from "@legioncode/client-ui";
import { useComposerPreferences } from "../../lib/composer-preferences";
import { useWebComposerProviderControls } from "./useWebComposerProviderControls.js";

type WebChatInputBarProps = Omit<
  ChatInputBarProps,
  | "renderModelPicker"
  | "teamBuilders"
  | "continuation"
  | "providerNotice"
  | "providerQuota"
  | "showContextWindowUsage"
> & {
  onContinue?: (text: string, admissionId?: string) => Promise<boolean>;
  setupLaunch?: SetupLaunch;
  requireProvider?: boolean;
  runId?: string;
  hasMessages?: boolean;
  onModelSelect?: (providerId: ProviderId, modelId: string) => void;
};

export function WebChatInputBar({
  onContinue,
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
  const { credentialScopeKey, routeConfirmed, openProviderSettings, loadingCloudProviders, readyForSetup, hasProviderConnection, ...providerControls } = useWebComposerProviderControls({
    runId,
    sessionId: props.sessionId,
    hasMessages,
    onModelSelect,
    isComposerActiveRun: Boolean(props.isLoading || props.canStop),
    isComposerAvailable: !props.isHidden || Boolean(props.isLoading || props.canStop),
  });
  const lead = useHostedLead(props.sessionId);
  const selected = lead.receipt?.selection;
  const [expanded, expand] = useState(false);
  const needsProvider = !selected && requireProvider && !hasProviderConnection;
  const { input, onSubmit, submissionUnavailableReason } = props;
  useEffect(() => {
    if (lead.blocked || !setupLaunch || (!selected && !readyForSetup) || needsProvider || hasMessages || submissionUnavailableReason) return;
    if (setupLaunch.claim(input)) void onSubmit();
  }, [lead.blocked, selected, setupLaunch, readyForSetup, needsProvider, hasMessages, submissionUnavailableReason, input, onSubmit]);
  const scope = JSON.stringify([credentialScopeKey, lead.receipt]);
  // An acknowledgement only consumes the exact draft that opened the review.
  const draft = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    draft.current = Symbol();
    return () => { draft.current = null; };
  }, [scope, input]);
  const inputBar = (
    <ChatInputBar
      {...props}
      {...providerControls}
      permissionEnvironment="hosted"
      continuation={onContinue && (selected || credentialScopeKey) ? {
        scope,
        hostedAgent: !!selected,
        confirmed: !lead.blocked && (!!selected || routeConfirmed),
        submit: async (text, admissionId) => {
          const owner = draft.current;
          if (!owner || lead.blocked || (!selected && !routeConfirmed)) return false;
          if (selected ? admissionId !== undefined : !admissionId || admissionId !== providerControls.teamLead?.admissionId) return false;
          const accepted = await onContinue(text, admissionId);
          if (accepted && draft.current === owner) props.onChange("");
          return accepted;
        },
      } : undefined}
      teamBuilders={selected || lead.blocked ? undefined : providerControls.teamBuilders}
      teamLead={selected ? {
        hostedAgent: true, source: selected.harness, modelId: selected.modelId, accountId: selected.connectionId,
      } : providerControls.teamLead}
      providerNotice={selected ? undefined : providerControls.providerNotice}
      providerQuota={selected ? undefined : providerControls.providerQuota}
      attachmentsAvailable={selected ? false : props.attachmentsAvailable}
      attachmentsUnavailableReason={selected ? "Switch to Native to send images." : props.attachmentsUnavailableReason}
      onFollowUpSubmit={selected || lead.blocked ? undefined : props.onFollowUpSubmit}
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
      submissionUnavailableReason={props.submissionUnavailableReason ?? lead.blocked ?? (needsProvider
        ? "Connect a provider to start." : undefined)}
      showSubmissionUnavailableNotice={props.showSubmissionUnavailableNotice ?? !needsProvider}
      composerPreferences={preferences}
      showContextWindowUsage={preferences.showContextWindowUsage}
    />
  );
  return (
    <>
      {!props.isHidden && lead.picker && <div className="mb-2 text-xs text-zinc-400">
        <button type="button" aria-expanded={expanded} className="rounded-full border border-white/15 px-3 py-1 hover:bg-white/5"
          onClick={() => expand(!expanded)}>
          Next turn · {selected ? (harnessCatalog.find(item => item.kind === selected.harness)?.label ?? selected.harness) +
            " · " + selected.modelId : lead.receipt ? "Native" : "Check agent"} {expanded ? "▴" : "▾"}
        </button>
        {lead.blocked && <span role="status" className="ml-2">{lead.blocked} <button type="button" className="underline" onClick={lead.retry}>Refresh</button>
          {lead.continueNative && <button className="ml-2 underline" type="button" onClick={lead.continueNative}>Continue with Native</button>}
        </span>}
        {expanded && <div className="mt-2 space-y-2 rounded-xl border border-white/10 p-3 [&_select]:max-w-full [&_select]:bg-zinc-900 [&_select]:p-1">
          <HarnessSelection {...lead.picker} />
          {lead.notice && <p role="status">{lead.notice}</p>}
          {selected && <p>The model picker below controls Native and separate Cloud drafts.</p>}
        </div>}
      </div>}
      {!lead.picker && lead.notice && !props.isHidden && <p className="mb-2 text-xs text-zinc-400">{lead.notice}
        {lead.retry && <button type="button" className="ml-2 underline" onClick={lead.retry}>Refresh agents</button>}
      </p>}
      {!selected && setupLaunch && !loadingCloudProviders && !hasMessages && !readyForSetup && !props.isHidden &&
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
