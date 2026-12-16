import { resolveImageInputSupport } from "@repo/shared-types";
import { desktopDraftPrompt, DesktopBrowserDraftChips, type BrowserDraftBinding } from "./DesktopBrowserDraft";
import {
  ChatErrorNotice,
  ChatInputBar,
  LocalAgentButton,
  type ChatInputBarProps,
  type ChatSubmitAttachments,
  type ComposerDelivery,
  useComposerPreferences,
  type ChatImageAttachmentDraftBinding,
  type ModelPickerHarness,
} from "@legioncode/client-ui";
import {
  type LocalWorkspaceGrant,
  type ThreadId,
  type WorkspaceId,
} from "@repo/platform-protocol";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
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
  type DesktopComposerDraftBinding,
} from "./useDesktopComposerDraft";

// Read only the last checked catalog. Typing must never connect to an MCP server.
async function loadEnabledTools() {
  const result = await window.desktop.manageMcp({ action: "list" });
  if ("error" in result) throw new Error(result.error);
  return result.servers.flatMap(({ enabled, selected, tools, name, revision }) => {
    if (!enabled) return [];
    return tools.filter(tool => !selected || selected.includes(tool.name)).map(tool => ({
      server: name, tool: tool.name, revision, description: tool.description,
    }));
  });
}

export interface DesktopComposerProps {
  client: (DesktopModelPickerClient & DesktopFileMentionsClient & Pick<AppServerClient, "workspaceSkills">) | null;
  workspaceId: WorkspaceId | null;
  grantedAt: LocalWorkspaceGrant["grantedAt"] | null;
  fileAvailability: { available: true } | { available: false; reason: string };
  threadId: ThreadId | null;
  providerReady?: boolean;
  unboundDraft?: DesktopComposerDraftBinding;
  draft?: DesktopComposerDraftBinding;
  imageDraft?: ChatImageAttachmentDraftBinding;
  browserDraft?: BrowserDraftBinding;
  workspaceBar?: ReactNode;
  busy: boolean;
  layout?: "hero" | "docked";
  isHidden?: boolean;
  showNativeRoute?: boolean;
  recoveredPrompt?: { clientRequestId: string; prompt: string; imageIds: readonly string[] } | null;
  viewActive?: boolean;
  submissionUnavailableReason?: string;
  onSubmit?: (
    prompt: string,
    configuration: LocalTurnConfiguration,
    expectedSelection: NonNullable<
      Awaited<ReturnType<DesktopModelPickerClient["getProviderSelection"]>>
    >,
    images?: LocalTurnStartParams["images"],
    delivery?: ComposerDelivery,
    draftImageIds?: readonly string[],
  ) => Promise<boolean>;
  canFollowUp?: boolean;
  onStop?: () => Promise<void>;
  onConnectProvider: () => void;
  onManageAgents?: () => void;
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
  providerReady = true,
  unboundDraft,
  draft,
  imageDraft,
  browserDraft,
  workspaceBar,
  busy,
  layout,
  isHidden = false,
  showNativeRoute = true,
  recoveredPrompt,
  viewActive = true,
  submissionUnavailableReason,
  onSubmit,
  canFollowUp = false,
  onStop,
  onConnectProvider,
  onManageAgents,
  onOpenToolSettings,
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
  const [openRequest, requestModel] = useState(0);
  const scopeReady = Boolean(client && providerReady && workspaceId && grantedAt && threadId);
  const updateDraft = draft.update;
  const removeImage = imageDraft?.remove;
  const handledRecovery = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!recoveredPrompt || handledRecovery.current === recoveredPrompt.clientRequestId) return;
    handledRecovery.current = recoveredPrompt.clientRequestId;
    updateDraft((current) => current.input === recoveredPrompt.prompt
      ? { ...current, input: "" }
      : current);
    for (const id of recoveredPrompt.imageIds) removeImage?.(id);
  }, [recoveredPrompt, updateDraft, removeImage]);
  const initialMode = initialConfiguration?.mode ?? (configurationOptions
    ? configurationOptions.modes.includes("build") ? "build" : "plan"
    : undefined);
  useEffect(() => {
    if (draft !== unboundDraft || draft.value.configurationTouched || !initialMode) return;
    updateDraft((current) => current.configurationTouched || current.configuration.mode === initialMode
      ? current
      : { ...current, configuration: { ...current.configuration, mode: initialMode } });
  }, [initialMode, draft, unboundDraft, updateDraft]);
  const configuration = pendingConfiguration ?? draft.value.configuration;
  const availableProductModes = configurationOptions?.productModesByMode?.[configuration.mode]
    ?? configurationOptions?.productModes ?? [];
  const configurationLocked = busy || pendingConfiguration !== null;
  const input = draft.value.input;
  // Without a Thread this is only a DOM/list key, never an SDK identity.
  const inputDomId = useId();
  const loadSkills = useCallback(async () => {
    if (!client || !workspaceId || !grantedAt) return [];
    const result = await client.workspaceSkills({ action: "list", workspaceId, grantedAt });
    return result.skills.filter(skill => skill.enabled);
  }, [client, workspaceId, grantedAt]);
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
  const reasoningNeedsConfirmation = !localChoice && !pendingConfiguration && !modelPicker.unavailableReason &&
    Boolean(requestedReasoning && selectedEffort === undefined);
  const selectedAgent = harnesses?.find((entry) => entry.id === localChoice?.harnessId);
  const canReviewHandoff = Boolean(localChoice && selectedAgent?.openTerminal && !configurationLocked &&
    workspaceId && grantedAt && viewActive && !isHidden && !submitting);
  const localExecutionNotice = localChoice
    ? selectedAgent?.openTerminal
      ? input.trim()
        ? "Send opens a handoff preview. Insert the reviewed text in the CLI to continue."
        : "The selected model opens in the CLI. Approve changes in its terminal."
      : "Open Coding agents to check the installed CLI."
    : undefined;
  const unavailable =
    localExecutionNotice ??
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
    (pendingSelection ? undefined : modelPicker.unavailableReason) ??
    (reasoningNeedsConfirmation ? "Confirm the reasoning effort for this model before sending." : undefined);

  const editVersion = useRef(0);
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
      (!input.trim() && !images?.length && !annotations.length)
    )
      return false;
    const prompt = input;
    const version = editVersion.current;
    submittingRequest.current = true;
    setSubmitting(true);
    setError(null);
    try {
      const expectedSelection = pendingSelection ?? modelPicker.selection;
      if (!expectedSelection)
        throw new Error("Select a provider and model before sending.");
      const accepted = await onSubmit(
        desktopDraftPrompt(prompt, annotations),
        pendingConfiguration ?? {
          ...configuration,
          ...(selectedEffort !== undefined ? { reasoningEffort: selectedEffort } : {}),
        },
        expectedSelection,
        images,
        delivery,
        attachments?.imageAttachments.map((attachment) => attachment.id),
      );
      if (accepted) {
        updateDraft((current) => editVersion.current === version && current.input === prompt ? { ...current, input: "" } : current);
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
      <ChatInputBar
        composerCommands={showNativeRoute && !configurationLocked && !submitting ? [
          { name: "model", description: "Choose a model for this chat", run: () => requestModel(n => n + 1) },
        ] : []}
        loadMcpTools={!localChoice && showNativeRoute && configuration.mode === "build" ? loadEnabledTools : undefined}
        onOpenToolSettings={localChoice ? undefined : onOpenToolSettings}
        workspaceBar={workspaceBar}
        imageDraft={imageDraft}
        draftContext={browserDraft?.entries.some((entry) => entry.kind === "browser") ? <DesktopBrowserDraftChips draft={browserDraft} /> : undefined}
        reviewComments={browserDraft?.reviewComments}
        onRemoveReviewComment={(id) => browserDraft?.remove([id])}
        isHidden={isHidden}
        viewActive={viewActive}
        {...mentions}
        loadSkills={!localChoice && client && workspaceId && grantedAt ? loadSkills : undefined}
        onFileMentionQueryChange={setMentionQuery}
        layout={layout}
        sessionId={threadId ?? inputDomId}
        input={input}
        onChange={(value) => {
          editVersion.current += 1;
          updateDraft((current) => ({ ...current, input: value }));
          setError(null);
        }}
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
        submissionUnavailableReason={canReviewHandoff ? undefined : unavailable}
        showSubmissionUnavailableNotice={false}
        attachmentsAvailable={attachmentsAvailable}
        attachmentsUnavailableReason={attachmentsUnavailableReason}
        renderModelPicker={
          isHidden || (!showNativeRoute && !harnesses?.length)
            ? undefined
            : (onModelSwitchWarning) => (
              <DesktopModelPicker
                openRequest={openRequest}
                controls={modelPicker}
                selectionOverride={pendingSelection ?? undefined}
                disabled={configurationLocked}
                onModelSwitchWarning={onModelSwitchWarning}
                onConnectProvider={onConnectProvider}
                onManageAgents={onManageAgents}
                onManageModels={onManageModels}
                harnesses={harnesses}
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
            {selectedAgent?.openTerminal && (
              <LocalAgentButton review={reviewHandoff} agent={selectedAgent} choice={localChoice} disabled={configurationLocked} />
            )}
            <button type="button" className="underline"
              onClick={() => updateDraft(current => ({ ...current, harnessChoice: undefined }))}>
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
          if (!localChoice) return submit(attachments);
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
