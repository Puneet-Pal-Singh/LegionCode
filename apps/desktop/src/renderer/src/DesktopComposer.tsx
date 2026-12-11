import { DesktopMcpPicker, McpDraftChips, validateAttachments } from "./DesktopMcpPicker";
import { desktopDraftPrompt, DesktopBrowserDraftChips, type BrowserDraftBinding } from "./DesktopBrowserDraft";
import {
  ChatErrorNotice,
  ChatInputBar,
  type ChatInputBarProps,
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
  recoveredPrompt?: { clientRequestId: string; prompt: string } | null;
  viewActive?: boolean;
  submissionUnavailableReason?: string;
  onSubmit?: (
    prompt: string,
    configuration: LocalTurnConfiguration,
    expectedSelection: NonNullable<
      Awaited<ReturnType<DesktopModelPickerClient["getProviderSelection"]>>
    >,
    images?: LocalTurnStartParams["images"],
  ) => Promise<boolean>;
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
      key={props.workspaceId && props.threadId ? `${props.workspaceId}:${props.threadId}` : "unbound-composer"}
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
  const scopeReady = Boolean(client && providerReady && workspaceId && grantedAt && threadId);
  const updateDraft = draft.update;
  useLayoutEffect(() => {
    if (recoveredPrompt) {
      updateDraft((current) => current.input === recoveredPrompt.prompt
        ? { ...current, input: "", mcpTools: undefined }
        : current);
    }
  }, [recoveredPrompt, updateDraft]);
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
  const attachmentsAvailable = Boolean(
    scopeReady &&
    configurationOptions?.attachments &&
    selectedModel?.capabilities?.supportsVision === true,
  );
  const attachmentsUnavailableReason = !scopeReady
    ? "Choose or restore a workspace and create a task before adding images."
    : !configurationOptions?.attachments
    ? "Image attachments are unavailable in the current Desktop runtime."
    : "Select a model that supports images to send these attachments.";
  const localChoice = draft.value.harnessChoice;
  const [pickingTools, setPickingTools] = useState(false);
  const build = !localChoice && configuration.mode === "build";
  const attached = build ? (pendingConfiguration ? pendingConfiguration.mcpTools : draft.value.mcpTools) : undefined;
  const openPicker = !localChoice && !configurationLocked && !submitting ? () => setPickingTools(true) : undefined;
  const selectTools = (mcpTools: LocalTurnConfiguration["mcpTools"]) => {
    updateDraft(current => ({ ...current, mcpTools }));
    setPickingTools(false);
    setError(null);
  };
  const hasBrowserChips = browserDraft?.entries.some(entry => entry.kind === "browser");
  const reasoningNeedsConfirmation = !localChoice && !pendingConfiguration && !modelPicker.unavailableReason &&
    Boolean(requestedReasoning && selectedEffort === undefined);
  const localExecutionNotice = localChoice ? "Local harness execution is unavailable in this build." : undefined;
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
      {pickingTools && openPicker && <DesktopMcpPicker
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
      <ChatInputBar
        onOpenMcp={openPicker}
        onOpenToolSettings={localChoice ? undefined : onOpenToolSettings}
        workspaceBar={workspaceBar}
        imageDraft={imageDraft}
        hasDraftContent={Boolean(hasBrowserChips || attached?.length)}
        draftContext={hasBrowserChips || attached ? <>
          {hasBrowserChips && <DesktopBrowserDraftChips draft={browserDraft} />}
          {attached && <McpDraftChips selection={attached} onOpen={openPicker} onChange={openPicker ? selectTools : undefined} />}
        </> : undefined}
        reviewComments={browserDraft?.reviewComments}
        onRemoveReviewComment={(id) => browserDraft?.remove([id])}
        isHidden={isHidden}
        viewActive={viewActive}
        {...mentions}
        loadSkills={!localChoice && client && workspaceId && grantedAt ? loadSkills : undefined}
        placeholder={!localChoice && workspaceId && grantedAt && configuration.mode === "build"
          ? "Ask LegionCode anything, @ for files, $ for skills"
          : undefined}
        onFileMentionQueryChange={setMentionQuery}
        layout={layout}
        sessionId={threadId ?? inputDomId}
        input={input}
        onChange={(value) => {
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
        submissionUnavailableReason={unavailable}
        showSubmissionUnavailableNotice={false}
        attachmentsAvailable={attachmentsAvailable}
        attachmentsUnavailableReason={attachmentsUnavailableReason}
        renderModelPicker={
          isHidden || !showNativeRoute
            ? undefined
            : (onModelSwitchWarning) => (
              <DesktopModelPicker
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
        providerNotice={localExecutionNotice ? <p role="status" className="mt-2 text-sm text-zinc-400">{localExecutionNotice} <button type="button" className="underline" onClick={() => updateDraft(current => ({ ...current, harnessChoice: undefined }))}>Use LegionCode</button></p> : pendingEffort && !showReasoningPicker ? (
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
        onSubmit={async (attachments) => {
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
            busy ||
            submittingRequest.current ||
            (!input.trim() && !images?.length && !annotations.length && !attached?.length)
          )
            return false;
          const prompt = input;
          submittingRequest.current = true;
          setSubmitting(true);
          setError(null);
          try {
            const expectedSelection = pendingSelection ?? modelPicker.selection;
            if (!expectedSelection)
              throw new Error("Select a provider and model before sending.");
            if (!pendingConfiguration) await validateAttachments(attached);
            const message = !prompt.trim() && attached?.length && !annotations.length && !images?.length
              ? "Use the attached MCP tools. Ask for any missing details before calling them." : prompt;
            const accepted = await onSubmit(
              desktopDraftPrompt(message, annotations),
              pendingConfiguration ?? {
                ...configuration,
                ...(attached ? { mcpTools: attached } : {}),
                ...(selectedEffort !== undefined ? { reasoningEffort: selectedEffort } : {}),
              },
              expectedSelection,
              images,
            );
            if (accepted) {
              updateDraft(current => ({
                ...current,
                input: current.input === prompt ? "" : current.input,
                mcpTools: current.mcpTools === draft.value.mcpTools ? undefined : current.mcpTools,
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
        }}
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
