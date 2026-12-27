import { approvedNativeHandoff } from "@legioncode/sdk";
import type { HarnessSelectionResponse } from "@repo/platform-protocol";
import { hostedLeadSelection, useDesktopHostedLead } from "./useDesktopHostedLead";
import { DesktopHandoffMenu } from "./DesktopHandoffMenu";
import { useDesktopHandoff } from "./useDesktopHandoff";
import { desktopDraftPrompt, DesktopBrowserDraftChips, type BrowserDraftBinding } from "./DesktopBrowserDraft";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChatErrorNotice,
  ChatInputBar,
  captureHostedNativeDraft,
  startHostedReplyTiming,
  useComposerPreferences,
  type ChatImageAttachmentDraftBinding,
  type ChatSubmitAttachments,
  type ReviewedBuilder,
  type HostedNativeDraft, type SetupLaunch,
} from "@legioncode/client-ui";
import { PRODUCT_MODES, RunModeSchema, resolveImageInputSupport, type BYOKResolution, type ProductMode, type ReasoningEffort, type RunMode } from "@repo/shared-types";
import { DesktopHostedModelPicker, hostedPickerPolicy } from "./DesktopHostedModelPicker";
import type { useDesktopHostedProviderSettings } from "./useDesktopHostedProviderSettings";

function CloudProviderNotice({ controls, onConnect }: {
  controls: DesktopHostedComposerProps["controls"];
  onConnect: () => void;
}) {
  const { provider } = controls;
  const error = provider.deviceKeys?.error ?? provider.error;
  if (!error || provider.status === "idle" || provider.status === "loading") return null;
  return <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-zinc-400">
    <span role="alert" className="min-w-40 flex-1">{error}</span>
    <button type="button" className="shrink-0 rounded-full border border-white/15 px-2.5 py-1 text-zinc-200 hover:bg-white/10"
      onClick={onConnect}>Provider settings</button>
  </div>;
}

export interface DesktopHostedComposerDraft {
  readonly input: string;
  readonly setupLaunch?: SetupLaunch;
  readonly mode: RunMode;
  readonly productMode: ProductMode;
  readonly reasoningEffort?: ReasoningEffort;
  readonly reasoningBinding?: string;
}
export interface DesktopHostedComposerProps {
  readonly leadTarget?: Parameters<typeof useDesktopHostedLead>[0];
  readonly allowSetup?: boolean;
  readonly draft: DesktopHostedComposerDraft;
  readonly imageDraft: ChatImageAttachmentDraftBinding;
  readonly browserDraft?: BrowserDraftBinding;
  readonly onDraftChange: (patch: Partial<DesktopHostedComposerDraft>) => void;
  readonly controls: ReturnType<typeof useDesktopHostedProviderSettings>;
  readonly workspaceId: string | null;
  /** Actual account/generation/workspace/session view identity; never a new runtime ID. */
  readonly scopeKey: string;
  readonly active: boolean;
  readonly layout?: "hero" | "docked";
  readonly workspaceBar?: ReactNode;
  readonly isHidden?: boolean;
  readonly configurationLocked?: boolean;
  readonly busy: boolean;
  readonly canStop: boolean;
  readonly onStop?: () => void | Promise<void>;
  readonly onConnectProvider: () => void;
  onManageAgents?: () => void;
  readonly onManageModels: () => void;
  readonly unavailableReason?: string;
  readonly canStartPair?: boolean;
  readonly onSubmit: (draft: HostedNativeDraft, selection: BYOKResolution | null, annotationIds: readonly string[], companion?: string, lead?: HarnessSelectionResponse) => Promise<boolean>;
  readonly onFollowUpSubmit?: (draft: HostedNativeDraft, selection: BYOKResolution, delivery: "queue" | "steer", annotationIds: readonly string[]) => Promise<boolean>;
}
const availableModes = RunModeSchema.options;
const availablePermissionModes = Object.values(PRODUCT_MODES);

/** Shared composer presentation; the host owns draft persistence, admission and retry identity. */
export function DesktopHostedComposer({
  leadTarget, allowSetup, draft, imageDraft, browserDraft, onDraftChange, controls, workspaceId, scopeKey, active, layout, workspaceBar, isHidden = false,
  configurationLocked = false, busy, canStop, onStop, onConnectProvider, onManageAgents, onManageModels,
  unavailableReason, onSubmit, onFollowUpSubmit, canStartPair,
}: DesktopHostedComposerProps) {
  const preferences = useComposerPreferences();
  const [openRequest, requestModel] = useState(0);
  const inputDomId = useId();
  const lifetime = useRef(0);
  const submitting = useRef<symbol | null>(null);
  const stopping = useRef<symbol | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [stopPending, setStopPending] = useState(false);
  const [error, setError] = useState<{ message: string; provider: boolean } | null>(null);
  useLayoutEffect(() => {
    lifetime.current += 1;
    submitting.current = null;
    stopping.current = null;
    setPreparing(false);
    setStopPending(false);
    setError(null);
    return () => { lifetime.current += 1; };
  }, [scopeKey, active, isHidden]);
  const hidden = !active || isHidden;
  const locked = configurationLocked || busy || preparing;
  const setupRequest = allowSetup && draft.setupLaunch?.matches(draft.input);
  const changeInput = (input: string) => { if (!hidden) { draft.setupLaunch?.cancel(); onDraftChange({ input }); setError(null); } };
  const handoff = useDesktopHandoff("cloud", workspaceId, scopeKey, !locked && !hidden,
    layout === "hero", draft.input, changeInput);
  const lead = useDesktopHostedLead(active ? leadTarget : undefined);
  const selection = controls.selection;
  const { status, catalog, credentials, selectedCredentialId, providerModels, visibleModelIds, applySessionSelection } = controls.provider;
  const admissionId = selection && credentials.find(key => key.status === "connected" &&
    key.providerId === selection.providerId && key.credentialId === selection.credentialId)?.admissionId;
  const canChooseBuilder = status === "ready" && !lead.selected && !lead.blocked && !locked && !hidden;
  const teamBuilders = useMemo(() => canChooseBuilder ? ChatInputBar.nativeBuilders(hostedPickerPolicy, {
    catalog, credentials, selectedCredentialId, providerModels, visibleModelIds, applySessionSelection,
  }) : undefined, [canChooseBuilder, catalog, credentials, selectedCredentialId, providerModels, visibleModelIds, applySessionSelection]);
  const selectedModel = selection && controls.picker.pages[selection.providerId]?.models
    .find((model) => model.id === selection.modelId);
  const acceptsImages = !lead.selected && resolveImageInputSupport(selectedModel ?? undefined) === true;
  const reasoning = controls.reasoning;
  const selectedEffort = reasoning && draft.reasoningEffort && draft.reasoningBinding === reasoning.key &&
    reasoning.efforts.includes(draft.reasoningEffort) ? draft.reasoningEffort : undefined;
  const reasoningChanged = Boolean(draft.reasoningEffort && !selectedEffort);
  const configurationUnavailable = !availableModes.includes(draft.mode) || !availablePermissionModes.includes(draft.productMode)
    ? "Choose an available mode before sending." : undefined;
  const reasoningUnavailable = reasoningChanged
    ? reasoning ? "Confirm the reasoning setting before sending." : "Wait for the selected model reasoning options to be confirmed."
    : undefined;
  const blocked = hidden ? "This conversation is not currently editable."
    : preparing ? "Confirming the selected agent…"
      : unavailableReason ?? configurationUnavailable ?? lead.blocked ?? (lead.selected ? undefined : reasoningUnavailable ?? controls.unavailableReason);

  const pair = canStartPair ? handoff.pair : undefined;
  const pairBlocked = Boolean(blocked || locked || draft.input || imageDraft.attachments.length ||
    imageDraft.isReading || browserDraft?.entries.length || draft.setupLaunch);
  const submit = async (attachments?: ChatSubmitAttachments, delivery?: "queue" | "steer", launch?: typeof pair,
    continuation?: { text: string; admissionId?: string }, builder?: ReviewedBuilder): Promise<boolean> => {
    const annotations = browserDraft?.entries ?? [];
    if ((continuation || builder) && (locked || launch || delivery || attachments || annotations.length || imageDraft.attachments.length ||
        imageDraft.isReading || (!lead.selected && !selection))) return false;
    if (launch && (pairBlocked || delivery || attachments)) return false;
    if (blocked || submitting.current || (attachments?.imageAttachments.length && !acceptsImages) || (!launch && !draft.input.trim() && !attachments?.imageAttachments.length && !annotations.length) ||
      (delivery ? !busy || !onFollowUpSubmit : busy)) return false;
    // Freeze the human's draft before any provider request can yield to editing or navigation.
    draft.setupLaunch?.cancel();
    const captured = Object.freeze({ ...draft });
    const capturedImages = Object.freeze((attachments?.imageAttachments ?? []).map((image) => Object.freeze({ ...image })));
    const messageId = crypto.randomUUID();
    if (!delivery) startHostedReplyTiming(messageId);
    const capturedLifetime = lifetime.current;
    const token = Symbol();
    submitting.current = token;
    setPreparing(true);
    setError(null);
    let resolved = false;
    try {
      const receipt = await lead.capture();
      if (capturedLifetime !== lifetime.current || submitting.current !== token) return false;
      const agent = receipt?.selection;
      if (agent && (delivery || launch || capturedImages.length)) return false;
      const expected = controls.selection;
      const selection = agent ? null : Object.freeze({ ...await controls.resolveForSubmission(captured.reasoningEffort && captured.reasoningBinding
        ? { key: captured.reasoningBinding, effort: captured.reasoningEffort } : undefined) });
      if (capturedLifetime !== lifetime.current || submitting.current !== token) return false;
      if ((continuation || builder) && (agent ? !lead.selected || builder || continuation?.admissionId !== undefined
          : lead.selected || !selection || !expected)) {
        throw new Error("The reviewed agent changed.");
      }
      const handoff = (continuation || builder) && selection && expected
        ? approvedNativeHandoff(builder ?? continuation?.admissionId, { ...expected, admissionId: admissionId ?? undefined }, selection)
        : undefined;
      resolved = true;
      const outgoing = captureHostedNativeDraft({
        id: messageId, prompt: continuation?.text ?? launch?.first ?? desktopDraftPrompt(captured.input, annotations),
        ...(capturedImages.length > 0 ? { imageAttachments: capturedImages } : {}),
        configuration: {
          ...handoff,
          mode: captured.mode, productMode: captured.productMode,
          ...(receipt ? { harnessSelection: hostedLeadSelection(receipt) } : {}),
          ...(selection ? {
            providerId: selection.providerId, modelId: selection.modelId,
            ...(captured.reasoningEffort ? { reasoningEffort: captured.reasoningEffort } : {}),
          } : {}),
        },
      });
      const ids = annotations.map(({ id }) => id);
      if (delivery) return !!selection && await onFollowUpSubmit!(outgoing, selection, delivery, ids);
      const pending = onSubmit(outgoing, selection, ids, launch?.second, receipt);
      launch?.dismiss();
      return await pending;
    } catch {
      if (capturedLifetime === lifetime.current) setError({ provider: !resolved && !lead.selected,
        message: lead.selected ? "Could not confirm the agent or model. Refresh agents or choose Native. Your draft has been kept."
          : resolved ? "The message could not be confirmed. Your draft has been kept."
          : "The selected hosted provider could not be confirmed. Your draft has been kept." });
      return false;
    } finally {
      if (submitting.current === token) {
        submitting.current = null;
        if (capturedLifetime === lifetime.current) setPreparing(false);
      }
    }
  };

  useEffect(() => {
    const launch = draft.setupLaunch;
    if (!allowSetup || !launch || blocked || locked || (!lead.selected && !selection) || draft.productMode !== "ask_always" ||
        imageDraft.attachments.length || browserDraft?.entries.length) return;
    // Defer past the development StrictMode lifetime reset before consuming the launch.
    const timer = window.setTimeout(() => { if (launch.claim(draft.input)) void submit(); }, 0);
    return () => window.clearTimeout(timer);
  });

  return <>
    {!hidden && error ? <ChatErrorNotice message={error.message}
      remediation={error.provider ? "Reconnect or select a hosted provider and model, then try again."
        : "Check the task status before retrying. Your existing draft has been kept."}
      actionLabel="Provider setup" onOpen={error.provider ? onConnectProvider : undefined} /> : null}
    {!hidden && lead.control}
    {handoff.panel}
    {pair && <section aria-label="Review two Cloud chats" className="composer-surface mb-2 space-y-2 text-sm">
      <p>Two separate chats will use the project, branch and model below. Each uses your Cloud provider.</p>
      {[pair.first, pair.second].map((prompt, index) => <details key={index}>
        <summary className="cursor-pointer">Agent {index + 1}</summary>
        <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs">{prompt}</pre>
      </details>)}
      {pairBlocked && <p role="status">{blocked ?? "Use an empty draft without attachments to start both chats."}</p>}
      <div className="flex justify-end gap-4">
        <button type="button" onClick={pair.dismiss}>Discard</button>
        <button type="button" className="rounded-full bg-zinc-100 px-3 py-1.5 text-zinc-950 disabled:opacity-50"
          disabled={pairBlocked} onClick={() => void submit(undefined, undefined, pair)}>Start two Cloud chats</button>
      </div>
    </section>}
    {setupRequest && !hidden && !locked && !lead.selected && !selection && controls.provider.status !== "loading" &&
      <div className="mb-3 flex flex-wrap items-center justify-center gap-2 text-sm text-zinc-400">
        {controls.provider.credentials.some(key => key.status === "connected")
          ? "Choose a model below to start setup."
          : <>Connect a provider to start setup.
            <button type="button" className="rounded-full bg-white px-3 py-1 text-zinc-900" onClick={onConnectProvider}>
              Connect provider
            </button>
          </>}
      </div>}
    <ChatInputBar
      setupRequest={setupRequest}
      continuation={!configurationLocked && leadTarget ? {
        scope: JSON.stringify([scopeKey, leadTarget.context?.threadId, lead.selected]),
        hostedAgent: !!lead.selected,
        confirmed: !lead.blocked && !!(lead.selected || selection),
        submit: (text, admissionId) => submit(undefined, undefined, undefined, { text, admissionId }),
      } : undefined}
      teamBuilders={teamBuilders}
      teamLead={lead.selected ? {
        hostedAgent: true, source: lead.selected.harness, modelId: lead.selected.modelId, accountId: lead.selected.connectionId,
      } : selection ? {
        source: selection.providerId, modelId: selection.modelId, accountId: selection.credentialId,
        admissionId: admissionId ?? undefined,
      } : undefined}
      composerCommands={[...(handoff.command ? [handoff.command] : []), ...(!locked ? [
        { name: "model", description: "Choose a model for this chat", run: () => requestModel(n => n + 1) },
      ] : [])]}
      imageDraft={imageDraft}
      attachmentsAvailable={!lead.selected && (!selection || acceptsImages)}
      attachmentsUnavailableReason={lead.selected ? "Switch to Native to send images." : "Choose a cloud model with confirmed image support or remove the attachments."}
      draftContext={browserDraft?.entries.some((entry) => entry.kind === "browser") ? <DesktopBrowserDraftChips draft={browserDraft} /> : undefined}
      reviewComments={browserDraft?.reviewComments}
      onRemoveReviewComment={(id) => browserDraft?.remove([id])}
      workspaceBar={workspaceBar ?? (handoff.command && !handoff.panel ? (
          <DesktopHandoffMenu onReview={handoff.command.run} />
        ) : null)}
      input={draft.input}
      onChange={changeInput}
      sessionId={`${scopeKey}:${inputDomId}`}
      layout={layout}
      isHidden={hidden}
      viewActive={active}
      mode={draft.mode}
      availableModes={availableModes}
      onModeChange={locked || hidden ? undefined : (mode) => {
        if (availableModes.includes(mode)) onDraftChange({ mode });
      }}
      permissionEnvironment="hosted"
      permissionMode={draft.productMode}
      availablePermissionModes={availablePermissionModes}
      onPermissionModeChange={locked || hidden ? undefined : (productMode) => {
        if (availablePermissionModes.includes(productMode)) onDraftChange({ productMode });
      }}
      composerPreferences={preferences}
      showContextWindowUsage={preferences.showContextWindowUsage}
      submissionUnavailableReason={blocked}
      showSubmissionUnavailableNotice={false}
      renderModelPicker={!active || (hidden && !busy) ? undefined : (onModelSwitchWarning) => (
        <DesktopHostedModelPicker
          openRequest={openRequest}
          controls={{ ...controls, selectModel: async (providerId, modelId) => {
            const capturedLifetime = lifetime.current;
            const changed = controls.provider.selectedProviderId !== providerId || controls.provider.selectedModelId !== modelId;
            await controls.selectModel(providerId, modelId);
            if (changed && capturedLifetime === lifetime.current) onModelSwitchWarning();
          } }}
          disabled={configurationLocked || preparing || (busy && !canStop)}
          onConnectProvider={onConnectProvider}
          onManageAgents={onManageAgents}
          onManageModels={onManageModels}
          reasoning={reasoning?.efforts.length ? {
            efforts: reasoning.efforts,
            value: selectedEffort ?? "default",
            disabled: locked,
            onChange: (value) => {
              if (locked || hidden) return;
              onDraftChange({
                reasoningEffort: value === "default" ? undefined : value,
                reasoningBinding: reasoning.key,
              });
            },
          } : undefined}
        />
      )}
      providerNotice={lead.selected ? undefined : reasoningChanged ? <div className="mt-2 flex flex-wrap items-center gap-x-2 text-xs text-zinc-400">
        <p role="status">
          {configurationLocked ? `Retry the unchanged message to keep its ${draft.reasoningEffort} reasoning.`
            : !reasoning ? "Confirming the selected model reasoning options…"
              : "Choose a reasoning setting for the selected model."}
        </p>
        {reasoning && !locked && !hidden ? <button type="button"
          className="rounded text-zinc-200 underline focus-visible:outline focus-visible:outline-1"
          onClick={() => onDraftChange({ reasoningEffort: undefined, reasoningBinding: reasoning.key })}>
          Use Default
        </button> : null}
      </div> : !hidden && !locked ? <CloudProviderNotice controls={controls} onConnect={onConnectProvider} /> : undefined}
      isLoading={busy}
      canStop={!hidden && canStop && !stopPending && Boolean(onStop)}
      onStop={onStop ? () => {
        if (hidden || !canStop || stopping.current) return;
        const token = Symbol();
        const capturedLifetime = lifetime.current;
        stopping.current = token;
        setStopPending(true);
        setError(null);
        void Promise.resolve().then(onStop).catch(() => {
          if (capturedLifetime === lifetime.current)
            setError({ message: "Stopping the cloud task could not be confirmed. Check its status before trying again.", provider: false });
        }).finally(() => {
          if (stopping.current === token) {
            stopping.current = null;
            if (capturedLifetime === lifetime.current) setStopPending(false);
          }
        });
      } : undefined}
      onSubmit={(attachments, _, builder) => submit(attachments, undefined, undefined, undefined, builder)}
      onFollowUpSubmit={!lead.selected && !lead.blocked && onFollowUpSubmit ? (attachments, delivery) => submit(attachments, delivery) : undefined}
    />
  </>;
}
