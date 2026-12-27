import { useDesktopCloudWorkers } from "./useDesktopCloudWorkers";
import { DesktopHandoffMenu } from "./DesktopHandoffMenu";
import { useDesktopHandoff } from "./useDesktopHandoff";
import { resolveImageInputSupport } from "@repo/shared-types";
import { ComposerCommandDialog, type ComposerPanel } from "./ComposerCommandDialog";
import { loadMcpTools, DesktopMcpPicker, McpDraftChips, validateAttachments } from "./DesktopMcpPicker";
import { desktopDraftPrompt, DesktopBrowserDraftChips, type BrowserDraftBinding } from "./DesktopBrowserDraft";
import {
  ChatErrorNotice,
  ChatInputBar,
  LocalAgentButton,
  type SpawnedChat,
  type ChatInputBarProps,
  type ChatSubmitAttachments,
  type ComposerDelivery,
  useComposerPreferences,
  useDevicePreferences,
  type ChatImageAttachmentDraftBinding,
  type ModelPickerHarness,
} from "@legioncode/client-ui";
import {
  childChatRequest, deviceChatSelection, supportsDeviceChat, ProviderIdSchema, type HarnessNextSelection,
  type LocalWorkspaceGrant,
  type ThreadId,
  type WorkspaceId,
} from "@repo/platform-protocol";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  LocalTurnConfigurationSchema,
  type AppServerClient,
  type LocalTurnConfiguration,
  type LocalTurnConfigurationOptions,
  type LocalTurnStartParams,
  type ContextBudgetSnapshot,
  type UsageCostSnapshot,
} from "@legioncode/sdk";
import {
  useDesktopFileMentions,
  type DesktopFileMentionsClient,
} from "./useDesktopFileMentions";
import {
  DesktopModelPicker,
  useDesktopModelPicker,
  type DesktopModelPickerClient,
} from "./DesktopModelPicker";
import {
  desktopDraftMode,
  seedLocalDraft,
  type DesktopComposerDraftBinding,
} from "./useDesktopComposerDraft";

export interface DesktopComposerProps {
  client: (DesktopModelPickerClient & DesktopFileMentionsClient & Pick<AppServerClient, "workspaceSkills">) | null;
  workspaceId: WorkspaceId | null;
  grantedAt: LocalWorkspaceGrant["grantedAt"] | null;
  fileAvailability: { available: true } | { available: false; reason: string };
  threadId: ThreadId | null;
  localChats?: readonly SpawnedChat[];
  providerReady?: boolean;
  unboundDraft?: DesktopComposerDraftBinding;
  draft?: DesktopComposerDraftBinding;
  imageDraft?: ChatImageAttachmentDraftBinding;
  browserDraft?: BrowserDraftBinding;
  machineName?: string;
  workspaceBar?: ReactNode;
  busy: boolean;
  deliveryPending?: boolean;
  layout?: "hero" | "docked";
  isHidden?: boolean;
  showNativeRoute?: boolean;
  pairUnavailable?: string;
  recoveredPrompt?: { clientRequestId: string; prompt: string; imageIds: readonly string[] } | null;
  viewActive?: boolean;
  submissionUnavailableReason?: string;
  onCloudReport?: (
    text: string, requestId: string, provider: NonNullable<DesktopComposerProps["pendingSelection"]>, device?: HarnessNextSelection,
  ) => Promise<void>;
  onSubmit?: (
    prompt: string,
    configuration: LocalTurnConfiguration,
    expectedSelection: NonNullable<
      Awaited<ReturnType<DesktopModelPickerClient["getProviderSelection"]>>
    >,
    images?: LocalTurnStartParams["images"],
    delivery?: ComposerDelivery,
    draftImageIds?: readonly string[],
    device?: HarnessNextSelection,
  ) => Promise<boolean>;
  canFollowUp?: boolean;
  onStop?: () => Promise<void>;
  onConnectProvider: () => void;
  onManageAgents?: () => void;
  onSideChat?: () => void;
  onOpenToolSettings?: ChatInputBarProps["onOpenToolSettings"];
  onManageModels: () => void;
  harnesses?: readonly ModelPickerHarness[];
  providerRevision: number;
  configurationOptions: LocalTurnConfigurationOptions | null;
  initialConfiguration: LocalTurnConfiguration | null;
  pendingConfiguration: LocalTurnConfiguration | null;
  pendingSelection: NonNullable<
    Awaited<ReturnType<DesktopModelPickerClient["getProviderSelection"]>>
  > | null;
  contextBudget?: ContextBudgetSnapshot | null;
  usage?: UsageCostSnapshot | null;
}

function deviceRoute(choice: { harnessId: string; modelId: string }) {
  const device = deviceChatSelection(choice.harnessId, choice.modelId);
  return { device, provider: { providerId: ProviderIdSchema.parse(device.harness), modelId: device.modelId } };
}

/** Draft and delivery state only. The provider route is read from the App Server. */
export function DesktopComposer(props: DesktopComposerProps) {
  const draft = props.draft ?? props.unboundDraft;
  if (!draft) throw new Error("Desktop composer requires its scoped draft binding.");
  return (
    <ThreadComposer
      key={JSON.stringify([props.workspaceId, props.grantedAt, props.threadId])}
      {...props}
      draft={draft}
    />
  );
}

function ThreadComposer({
  client,
  workspaceId,
  grantedAt,
  fileAvailability,
  threadId,
  localChats = [],
  providerReady = true,
  unboundDraft,
  draft,
  imageDraft,
  browserDraft,
  machineName,
  workspaceBar,
  busy,
  deliveryPending = false,
  layout,
  isHidden = false,
  showNativeRoute = true,
  pairUnavailable,
  recoveredPrompt,
  viewActive = true,
  submissionUnavailableReason,
  onCloudReport,
  onSubmit,
  canFollowUp = false,
  onStop,
  onConnectProvider,
  onManageAgents,
  onOpenToolSettings,
  onSideChat,
  onManageModels,
  harnesses,
  providerRevision,
  configurationOptions,
  initialConfiguration,
  pendingConfiguration,
  pendingSelection,
  contextBudget = null,
  usage = null,
}: DesktopComposerProps & { draft: DesktopComposerDraftBinding }) {
  const preferences = useComposerPreferences();
  const scopeReady = Boolean(client && providerReady && workspaceId && grantedAt && threadId);
  const updateDraft = draft.update;
  const outstanding = draft.outstanding;
  const removeImage = imageDraft?.remove;
  const recoveredId = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!recoveredPrompt || recoveredId.current === recoveredPrompt.clientRequestId) return;
    recoveredId.current = recoveredPrompt.clientRequestId;
    // Goals, tool-only requests and annotations change the prompt on the wire.
    // Clear only the original draft when history confirms a delayed send.
    const sent = outstanding?.current?.sent === recoveredPrompt.prompt ? outstanding.current : null;
    if (outstanding) outstanding.current = null;
    updateDraft(current => {
      if (!sent && current.input !== recoveredPrompt.prompt) return current;
      return {
        ...current,
        input: current.input === (sent?.raw ?? recoveredPrompt.prompt) ? "" : current.input,
        mcpTools: undefined,
        configuration: { ...current.configuration, contextAction: undefined },
      };
    });
    if (sent?.annotationIds.length) browserDraft?.remove(sent.annotationIds);
    for (const id of recoveredPrompt.imageIds) removeImage?.(id);
  }, [recoveredPrompt, updateDraft, browserDraft, removeImage, outstanding]);
  const initialMode = desktopDraftMode(configurationOptions, initialConfiguration);
  const { newChatAgent, newChatPermissions } = useDevicePreferences();
  useEffect(() => {
    if (draft !== unboundDraft || draft.value.configurationTouched) return;
    updateDraft(current => seedLocalDraft(current, configurationOptions, initialMode));
  }, [initialMode, draft, unboundDraft, updateDraft, newChatAgent, newChatPermissions, configurationOptions]);
  // CLI pairs run with a read-only admission even when launched from Build.
  // Keep the draft mode stable during delivery and unchanged retries.
  const configuration = pendingConfiguration && !draft.value.harnessChoice
    ? pendingConfiguration : draft.value.configuration;
  const availableProductModes = configurationOptions?.productModesByMode?.[configuration.mode]
    ?? configurationOptions?.productModes ?? [];
  const configurationLocked = busy || pendingConfiguration !== null;
  const input = draft.value.input;
  // Without a Thread this is only a DOM/list key, never an SDK identity.
  const inputDomId = useId();
  const loadSkills = useCallback(async () => {
    if (!client || !workspaceId || !grantedAt) return [];
    const result = await client.workspaceSkills({ action: "list", workspaceId, grantedAt });
    return result.skills.filter(skill => skill.enabled && skill.userInvocable !== false &&
      (!skill.agent || skill.agent === configuration.mode));
  }, [client, workspaceId, grantedAt, configuration.mode]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const slash = mentionQuery?.lastIndexOf("/") ?? -1;
  const mentionDirectory =
    slash >= 0 ? mentionQuery!.slice(0, slash).replace(/^(?:\.\/)+/, "") || "." : ".";
  const mentions = useDesktopFileMentions({
    client,
    workspace: scopeReady && workspaceId && grantedAt ? { workspaceId, grantedAt, readiness: "ready" } : null,
    directory: mentionDirectory,
    availability:
      scopeReady && fileAvailability.available && mentionQuery !== null && !isHidden
        ? { available: true }
        : {
            available: false,
            reason: fileAvailability.available
              ? "Type @ to add files."
              : fileAvailability.reason,
          },
  });
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [stopping, setStopping] = useState(false);
  const submittingRequest = useRef(false);
  const stoppingRequest = useRef(false);

  const modelPicker = useDesktopModelPicker(
    client,
    providerRevision,
    workspaceId && grantedAt ? { workspaceId, grantedAt } : null,
    providerReady,
  );
  const selectedRoute = pendingSelection ?? modelPicker.selection;
  const mcpScope = useMemo(() => ({
    workspaceId: workspaceId ?? "", providerId: selectedRoute?.providerId ?? "", agentId: "native" as const,
  }), [workspaceId, selectedRoute?.providerId]);
  const availableMcpTools = useCallback(() => loadMcpTools(mcpScope), [mcpScope]);
  const selectedModel = selectedRoute
    ? modelPicker.current?.models[selectedRoute.providerId]?.find(
        (model) => model.id === selectedRoute.modelId,
      )
    : undefined;
  const runtimeRoute = selectedModel?.runtimeRoute;
  const reasoningKey = selectedRoute && runtimeRoute ? JSON.stringify([
    selectedRoute.providerId, selectedRoute.modelId, runtimeRoute.providerId,
    runtimeRoute.modelId, runtimeRoute.transport, runtimeRoute.endpoint,
  ]) : null;
  const reasoningEfforts = selectedModel?.capabilities?.reasoningEfforts ?? [];
  const requestedReasoning = draft.value.reasoning;
  const selectedEffort = reasoningKey && requestedReasoning?.modelKey === reasoningKey &&
    reasoningEfforts.includes(requestedReasoning.effort) ? requestedReasoning.effort : undefined;
  const pendingEffort = pendingConfiguration?.reasoningEffort;
  const visibleEffort = pendingConfiguration ? pendingEffort : selectedEffort;
  const showReasoningPicker = Boolean(reasoningKey && reasoningEfforts.length &&
    (!pendingEffort || reasoningEfforts.includes(pendingEffort)));
  const reviewHandoff = useRef<() => void>(null);
  const localChoice = draft.value.harnessChoice;
  const vision = resolveImageInputSupport(selectedModel);
  // A welcome draft moves to the newly created task. Only delivery requires a route.
  const attachmentsAvailable = !localChoice && (!threadId || Boolean(
    showNativeRoute && scopeReady && configurationOptions?.attachments && vision === true,
  ));
  const attachmentsUnavailableReason = localChoice || !showNativeRoute
    ? "Switch to LegionCode to send images."
    : !scopeReady || !configurationOptions?.attachments
      ? "Image attachments are unavailable in this workspace."
      : vision === false
        ? "Choose a model that accepts images or remove the attachments."
        : "Choose a model with confirmed image support.";
  const [pickingTools, setPickingTools] = useState<"tools" | "content" | "web" | false>(false);
  const [modelRequest, requestModel] = useState(0);
  const [panel, setPanel] = useState<ComposerPanel>();
  if (isHidden || !viewActive) {
    if (panel) setPanel(undefined);
    if (pickingTools) setPickingTools(false);
  }
  const goal = draft.value.goal;
  const contextAction = configuration.contextAction;
  function changeContext(action?: LocalTurnConfiguration["contextAction"]) {
    updateDraft(current => ({ ...current, configurationTouched: true,
      configuration: { ...current.configuration, contextAction: action } }));
  }
  function changeGoal(value: string) {
    updateDraft(current => ({ ...current, goal: value || undefined }));
    setPanel(undefined);
  }
  const build = !localChoice && configuration.mode === "build";
  const selection = pendingConfiguration ? pendingConfiguration.mcpTools : draft.value.mcpTools;
  const attached = build ? selection : undefined;
  const openPicker = !localChoice && !configurationLocked && !submitting ? () => setPickingTools("tools") : undefined;
  const selectTools = (mcpTools: LocalTurnConfiguration["mcpTools"]) => {
    updateDraft(current => ({ ...current, mcpTools }));
    setPickingTools(false);
    setError(null);
  };
  const hasBrowserChips = browserDraft?.entries.some(entry => entry.kind === "browser");
  const editVersion = useRef(0);
  const changeInput = (value: string) => {
    editVersion.current += 1;
    updateDraft(current => ({ ...current, input: value }));
    setError(null);
  };
  const handoff = useDesktopHandoff("local", workspaceId, threadId ?? inputDomId,
    viewActive && !isHidden && !localChoice && !configurationLocked && !submitting && !deliveryPending,
    layout === "hero", input, changeInput);
  const selectedAgent = harnesses?.find((entry) => entry.id === localChoice?.harnessId);
  const deviceChoice = localChoice && selectedAgent?.openTerminal && supportsDeviceChat(localChoice.harnessId)
    ? localChoice : undefined;
  const canReport = onCloudReport && scopeReady && showNativeRoute &&
    !configurationLocked && !submitting && !deliveryPending &&
    !submissionUnavailableReason && configurationOptions?.modes.includes("plan") &&
    (configurationOptions.productModesByMode?.plan ?? configurationOptions.productModes).includes("ask_always");
  const reportLocal = !canReport ? undefined : deviceChoice ? (text: string, requestId: string) => {
    const { provider, device } = deviceRoute(deviceChoice);
    return onCloudReport(text, requestId, provider, device);
  } : !localChoice && selectedRoute && !modelPicker.unavailableReason
    ? (text: string, requestId: string) => onCloudReport(text, requestId, selectedRoute) : undefined;
  const workers = useDesktopCloudWorkers("local", workspaceId, threadId,
    viewActive && !isHidden && !!threadId, input, changeInput, reportLocal,
    !localChoice && showNativeRoute && selectedRoute ? selectedRoute : undefined, localChats);
  const cloudReview = !configurationLocked && !submitting && !deliveryPending && !imageDraft?.isReading &&
    !imageDraft?.attachments.length && !browserDraft?.entries.length && !attached?.length && !contextAction
    ? workers.review ? () => workers.review?.(configuration.mode !== "build" || Boolean(goal)) : handoff.command?.reviewRequest
    : undefined;
  const commands: NonNullable<ChatInputBarProps["composerCommands"]>[number][] = [];
  if (workers.command) commands.push(workers.command);
  if (handoff.command) commands.push(handoff.command);
  if (onSideChat && !submitting && !pendingConfiguration) {
    commands.push({ name: "side", description: "Open a side chat in this workspace", run: onSideChat },
      { name: "btw", description: "Open a side chat", run: onSideChat });
  }
  if (!configurationLocked && !submitting) {
    if (showNativeRoute) commands.push({ name: "model", description: "Choose the model for this chat", run: () => requestModel(n => n + 1) });
    if (!localChoice && threadId) commands.push(
      { name: "clear", description: "Start fresh on your next message and keep earlier messages visible", run: () => changeContext("clear") },
      { name: "compact", description: "Condense earlier context for your next message", run: () => changeContext("compact") },
      { name: "goal", description: "Pin a goal to messages in this task", run: () => setPanel("goal") },
    );
    if (openPicker) commands.push(
      { name: "prompts", description: "Preview MCP prompts and resources", run: () => setPickingTools("content") },
      { name: "webmcp", description: "Find tools in open browser tabs", run: () => setPickingTools("web") },
    );
  }
  commands.push(
    { name: "feedback", description: "Draft feedback to copy and share", run: () => setPanel("feedback") },
    { name: "usage-limits", description: "Show reported usage and context limits", run: () => setPanel("usage") },
  );
  const reasoningNeedsConfirmation = !localChoice && !pendingConfiguration && !modelPicker.unavailableReason &&
    Boolean(requestedReasoning && selectedEffort === undefined);
  const pair = localChoice && childChatRequest(input);
  const devicePair = pair && configuration.mode === "build" && threadId && !pairUnavailable && showNativeRoute &&
    !attached?.length && !imageDraft?.attachments.length && !browserDraft?.entries.length && !contextAction && !goal
    ? deviceChoice : undefined;
  const canReviewHandoff = Boolean(!pair && localChoice && selectedAgent?.openTerminal && !configurationLocked &&
    workspaceId && grantedAt && viewActive && !isHidden && !submitting);
  const localExecutionNotice = pair
    ? devicePair ? `Local uses ${selectedAgent?.label} in read-only mode. Only the Cloud assignment goes to LegionCode Cloud.`
      : configuration.mode === "plan" ? "Switch to Build to launch chats. Local CLI work stays read-only."
      : pairUnavailable ?? submissionUnavailableReason ?? (!threadId ? "Open a local project chat first."
        : !selectedAgent?.openTerminal || !supportsDeviceChat(localChoice.harnessId)
          ? "Choose an installed CLI with noninteractive support." : "Remove attachments and goals before starting chats.")
    : localChoice && cloudReview && workers.review
    ? "Cloud workers use your hosted model. Your selected CLI stays local."
    : localChoice
    ? selectedAgent?.openTerminal
      ? input.trim()
        ? "Send opens a handoff preview. Insert the reviewed text in the CLI to continue."
        : "The selected model opens in the CLI. Approve changes in its terminal."
      : "Open Coding agents to check the installed CLI."
    : undefined;
  const unavailable =
    (devicePair ? undefined : localExecutionNotice) ??
    submissionUnavailableReason ??
    (!scopeReady
      ? "Choose or restore a workspace and create a task before sending."
      : !onSubmit ? "Message delivery is unavailable for this task." : undefined) ??
    (!configurationOptions
      ? "Local execution configuration is unavailable. Restart Desktop to reconnect."
      : !configurationOptions.modes.includes(configuration.mode)
        ? "This execution mode is unavailable in the current environment."
        : !availableProductModes.includes(configuration.productMode)
          ? "This permission level is unavailable in the current environment."
          : undefined) ??
    (submitting ? "Confirming message delivery…" : undefined) ??
    (devicePair || pendingSelection ? undefined : modelPicker.unavailableReason) ??
    (reasoningNeedsConfirmation ? "Confirm the reasoning effort for this model before sending." : undefined);

  async function submit(attachments?: ChatSubmitAttachments, delivery?: ComposerDelivery) {
    const images = attachments?.imageAttachments.map(
      ({ dataUrl, name, mediaType }) => ({ dataUrl, name, mediaType }),
    );
    const annotations = browserDraft?.entries ?? [];
    if (
      isHidden ||
      !scopeReady ||
      !onSubmit ||
      (images?.length && !attachmentsAvailable) ||
      unavailable ||
      (delivery ? !busy || !canFollowUp : busy) ||
      submittingRequest.current ||
      (!input.trim() && !images?.length && !annotations.length && !attached?.length)
    )
      return false;
    const prompt = input;
    const version = editVersion.current;
    submittingRequest.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const { device, provider: expectedSelection } = devicePair ? deviceRoute(devicePair)
        : { device: undefined, provider: selectedRoute };
      if (!expectedSelection)
        throw new Error("Select a provider and model before sending.");
      if (delivery && (attached || contextAction)) {
        throw new Error("Send tool selections and context changes after the active turn finishes.");
      }
      if (!pendingConfiguration) await validateAttachments(attached, mcpScope);
      const message = !prompt.trim() && attached?.length && !annotations.length && !images?.length
        ? "Use the attached MCP tools. Ask for any missing details before calling them." : prompt;
      const sent = desktopDraftPrompt(goal ? "Task goal\n" + goal + "\n\n" + message : message, annotations);
      if (outstanding && !delivery && !pendingConfiguration) {
        outstanding.current = { sent, raw: prompt, annotationIds: annotations.map(entry => entry.id) };
      }
      const accepted = await onSubmit(
        sent,
        device ? { mode: "plan", productMode: "ask_always" } : pendingConfiguration ?? {
          ...configuration,
          ...(attached ? { mcpTools: attached } : {}),
          ...(selectedEffort !== undefined ? { reasoningEffort: selectedEffort } : {}),
        },
        expectedSelection,
        images,
        delivery,
        attachments?.imageAttachments.map((item) => item.id),
        device,
      );
      if (accepted) {
        if (outstanding) outstanding.current = null;
        draft.settleAfterNavigation?.();
        updateDraft(current => ({
          ...current,
          input: editVersion.current === version && current.input === prompt ? "" : current.input,
          mcpTools: current.mcpTools === draft.value.mcpTools ? undefined : current.mcpTools,
          configuration: { ...current.configuration, contextAction: undefined },
        }));
        browserDraft?.remove(annotations.map(({ id }) => id));
      }
      return accepted;
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "The message could not be confirmed. Your draft has been kept.",
      );
      return false;
    } finally {
      submittingRequest.current = false;
      setSubmitting(false);
    }
  }

  return (
    <div>
      {error ? (
        <ChatErrorNotice
          message={error}
          remediation="Your draft has been kept."
          actionLabel="Provider setup"
          onOpen={modelPicker.error ? onConnectProvider : undefined}
        />
      ) : null}
      {panel && <ComposerCommandDialog panel={panel} goal={goal} budget={contextBudget} usage={usage}
        onSetGoal={changeGoal} onClose={() => setPanel(undefined)} />}
      {pickingTools && openPicker && <DesktopMcpPicker key={JSON.stringify(mcpScope)} scope={mcpScope}
        showContent={pickingTools === "content"}
        scanWeb={pickingTools === "web"}
        selection={attached}
        build={build}
        onChange={selectTools}
        onInsert={context => {
          setPickingTools(false);
          updateDraft(current => ({ ...current, input: current.input ? current.input + "\n\n" + context : context }));
        }}
        onClose={() => setPickingTools(false)}
        onManage={onOpenToolSettings ? () => {
          setPickingTools(false);
          onOpenToolSettings("mcp");
        } : undefined}
      />}
      {workers.panel}
    {handoff.panel}
      <ChatInputBar
        composerCommands={commands}
        loadMcpTools={build && openPicker ? availableMcpTools : undefined}
        onAttachMcpTool={build && openPicker ? ref => {
          if (attached?.some(t => t.revision === ref.revision && t.tool === ref.tool)) return;
          if (attached && attached.length >= 32) return setError("Remove a tool before attaching more than 32.");
          selectTools([...(attached ?? []), ref]);
        } : undefined}
        onOpenMcp={openPicker}
        onOpenToolSettings={localChoice ? undefined : onOpenToolSettings}
        workspaceBar={workspaceBar ?? (handoff.command && !handoff.panel ? (
          <DesktopHandoffMenu machineName={machineName || "This device"} onReview={handoff.command.run} />
        ) : null)}
        imageDraft={imageDraft}
        hasDraftContent={Boolean(hasBrowserChips || attached?.length)}
        draftContext={hasBrowserChips || selection || contextAction || goal ? <>
          {!build && selection && <button type="button" disabled={configurationLocked || submitting}
            className="m-1 rounded-md bg-white/10 px-2 py-1 text-xs"
            title="Remove the unused MCP selection from this draft" onClick={() => selectTools(undefined)}>
            {selection.length ? "MCP tools paused" : "MCP off"} · Build only ×
          </button>}
          {contextAction && <button className="m-1 rounded-md bg-white/10 px-2 py-1 text-xs" disabled={configurationLocked || submitting}
            onClick={() => changeContext()}>{contextAction === "clear" ? "Fresh context" : "Compact context"} on send ×</button>}
          {goal && <button className="m-1 max-w-[90%] truncate rounded-md bg-white/10 px-2 py-1 text-xs"
            title={goal} disabled={configurationLocked || submitting} onClick={() => setPanel("goal")}>Goal · {goal}</button>}
          {hasBrowserChips && <DesktopBrowserDraftChips draft={browserDraft} />}
          {attached && <McpDraftChips selection={attached} onOpen={openPicker} onChange={openPicker ? selectTools : undefined} />}
        </> : undefined}
        reviewComments={browserDraft?.reviewComments}
        onRemoveReviewComment={(id) => browserDraft?.remove([id])}
        isHidden={isHidden}
        viewActive={viewActive}
        {...mentions}
        loadSkills={!localChoice && client && workspaceId && grantedAt ? loadSkills : undefined}
        onFileMentionQueryChange={setMentionQuery}
        layout={layout}
        sessionId={threadId ?? inputDomId}
        input={deliveryPending ? "" : input}
        inputReadOnly={deliveryPending}
        onChange={changeInput}
        mode={configuration.mode}
        permissionEnvironment="local"
        availableModes={configurationOptions?.modes ?? []}
        onModeChange={
          configurationLocked || !configurationOptions
            ? undefined
            : (mode) => {
                if (!configurationOptions.modes.includes(mode)) return;
                updateDraft((current) => {
                  const allowed = configurationOptions.productModesByMode?.[mode]
                    ?? configurationOptions.productModes;
                  const supervised = LocalTurnConfigurationSchema.parse({ mode }).productMode;
                  return {
                    ...current,
                    configurationTouched: true,
                    configuration: {
                      ...current.configuration, mode,
                      productMode: allowed.includes(current.configuration.productMode)
                        ? current.configuration.productMode
                        : allowed.includes(supervised) ? supervised : current.configuration.productMode,
                    },
                  };
                });
              }
        }
        permissionMode={configuration.productMode}
        availablePermissionModes={availableProductModes}
        onPermissionModeChange={
          configurationLocked || !configurationOptions
            ? undefined
            : (productMode) => {
                if (!availableProductModes.includes(productMode))
                  return;
                updateDraft((current) => ({
                  ...current,
                  configurationTouched: true,
                  configuration: { ...current.configuration, productMode },
                }));
              }
        }
        composerPreferences={preferences}
        contextBudget={contextBudget}
        usage={usage}
        showContextWindowUsage={preferences.showContextWindowUsage}
        submissionUnavailableReason={canReviewHandoff || cloudReview ? undefined : unavailable}
        showSubmissionUnavailableNotice={false}
        attachmentsAvailable={!deliveryPending && attachmentsAvailable}
        attachmentsUnavailableReason={attachmentsUnavailableReason}
        renderModelPicker={
          (isHidden && !busy) || (!showNativeRoute && !harnesses?.length)
            ? undefined
            : (onModelSwitchWarning) => (
              <DesktopModelPicker
                openRequest={modelRequest}
                controls={modelPicker}
                selectionOverride={pendingSelection ?? undefined}
                disabled={submitting || deliveryPending || pendingConfiguration !== null || (busy && Boolean(localChoice))}
                onModelSwitchWarning={onModelSwitchWarning}
                onConnectProvider={onConnectProvider}
                onManageAgents={onManageAgents}
                onManageModels={onManageModels}
                harnesses={busy ? undefined : harnesses}
                harnessChoice={localChoice} onHarnessChoice={choice => updateDraft(current => ({ ...current, configurationTouched: true, harnessChoice: choice }))}
                reasoning={showReasoningPicker && reasoningKey ? {
                  efforts: reasoningEfforts,
                  value: visibleEffort ?? "default",
                  disabled: configurationLocked || modelPicker.saving,
                  onChange: (effort) => updateDraft((current) => ({
                    ...current,
                    configurationTouched: true,
                    reasoning: effort === "default" ? undefined : { modelKey: reasoningKey, effort },
                  })),
                } : undefined}
              />
            )
        }
        providerNotice={localExecutionNotice ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <span role="status">{localExecutionNotice}</span>
            {!pair && selectedAgent?.openTerminal && !cloudReview && (
              <LocalAgentButton review={reviewHandoff} agent={selectedAgent} choice={localChoice} disabled={configurationLocked} />
            )}
            <button type="button" className="underline"
              onClick={() => updateDraft(current => ({ ...current, harnessChoice: undefined, configurationTouched: true }))}>
              Use LegionCode
            </button>
          </div>
        ) : pendingEffort && !showReasoningPicker ? (
          <p role="status" className="mt-2 text-xs text-zinc-400">Kept message reasoning: {pendingEffort}.</p>
        ) : reasoningNeedsConfirmation ? (
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
            <span role="status">Choose a reasoning setting for the selected model.</span>
            <button type="button" className="rounded text-zinc-200 underline"
              disabled={configurationLocked || modelPicker.saving}
              onClick={() => updateDraft(current => current.reasoning === requestedReasoning
                ? { ...current, configurationTouched: true, reasoning: undefined }
                : current)}>
              Use Default
            </button>
          </div>
        ) : undefined}
        isLoading={busy}
        canStop={busy && Boolean(onStop) && !stopping}
        onSubmit={(attachments) => {
          if (cloudReview && !attachments?.imageAttachments.length) {
            cloudReview();
            return false;
          }
          if (/^\/cloud(?:\s|$)/iu.test(input.trim())) {
            setError("Open a connected project chat and send the Cloud command without attachments or tools.");
            return false;
          }
          if (devicePair || !localChoice) return submit(attachments);
          // Preview leaves native drafts and attachments in the composer.
          if (canReviewHandoff) reviewHandoff.current?.();
          return false;
        }}
        onFollowUpSubmit={!localChoice && canFollowUp ? submit : undefined}
        onStop={
          onStop
            ? () => {
                if (stoppingRequest.current) return;
                stoppingRequest.current = true;
                setStopping(true);
                setError(null);
                void onStop()
                  .catch(() =>
                    setError(
                      "Stop could not be confirmed. Waiting for runtime status.",
                    ),
                  )
                  .finally(() => {
                    stoppingRequest.current = false;
                    setStopping(false);
                  });
              }
            : undefined
        }
      />
    </div>
  );
}
