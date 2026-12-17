import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useLocalAgentHandoff } from "../harness/LocalAgentHandoff.js";
import { useDevicePreference } from "../settings/devicePreferences.js";
import { ComposerSnapshot } from "../harness/composerHandoff.js";
import { HandoffHistory } from "../harness/handoffHistory.js";
import { OpenCloudDraft } from "../harness/CloudAgentProvider.js";
import { createPortal } from "react-dom";
import {
  Check,
  Cloud,
  ChevronDown,
  Plug,
  ChevronRight,
  Bot,
  KeyRound,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Star,
} from "lucide-react";
import {
  AXIS_PROVIDER_ID,
  type BYOKCredential as ProviderCredential,
  type ProviderProductPolicy,
  canShowProviderInPrimaryUi,
  type ProviderRegistryEntry,
  type ReasoningEffort,
} from "@repo/shared-types";
import {
  type ModelPickerDiscoveryView as ProviderModelDiscoveryView,
  type ModelPickerModel as ProviderModelOption,
} from "./modelPickerTypes.js";
import { isProviderModelAvailable } from "./providerModelAvailability.js";
import { formatModelDisplayName } from "./modelDisplayName.js";
import { useModelFavorites, toggleModelFavorite } from "./modelFavorites.js";
import { ModelPickerDetailsPanel } from "./ModelPickerDetailsPanel.js";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { LegionCodeMark } from "../LegionCodeMark.js";
import { ProviderIcon } from "./ProviderIcon.js";
import type { ProviderSettingsPort } from "./ProviderSettingsPort.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";

export interface ModelPickerReasoning {
  efforts: readonly ReasoningEffort[];
  value: ReasoningEffort | "default";
  onChange: (value: ReasoningEffort | "default") => void;
  disabled?: boolean;
}

export interface ModelPickerHarness {
  id: string;
  label: string;
  icon: string;
  unavailableReason: string;
  openTerminal?: (choice?: PickerHarnessChoice, draft?: string, append?: (proposal: string) => boolean) => boolean;
  favorites?: readonly string[];
  toggleFavorite?: (modelId: string) => Promise<void>;
  models?: readonly { id: string; name: string; efforts: readonly string[] }[];
}
export interface PickerHarnessChoice { harnessId: string; modelId: string; effort?: string }


export interface ModelPickerPopoverProps {
  openRequest?: number;
  policy: ProviderProductPolicy;
  catalog: ProviderRegistryEntry[];
  credentials: ReadonlyArray<Pick<ProviderCredential, "providerId">>;
  providerModels: Record<string, ProviderModelOption[]>;
  visibleModelIds: Record<string, Set<string>>;
  selectedProviderId: string | null;
  selectedModelId: string | null;
  selectedModelView?: ProviderModelDiscoveryView;
  getProviderPage?: (providerId: string) => { hasMore?: boolean; busy?: boolean };
  onSelectModel: (providerId: string, modelId: string) => Promise<void | "close">;
  harnesses?: readonly ModelPickerHarness[];
  harnessChoice?: PickerHarnessChoice;
  onHarnessChoice?: (choice: PickerHarnessChoice | undefined) => void;
  reasoning?: ModelPickerReasoning;
  onSelectModelView?: (view: ProviderModelDiscoveryView) => Promise<void>;
  onLoadMoreSelectedProviderModels?: (
    providerId: string,
  ) => Promise<ProviderModelOption[]>;
  onEnsureSelectedProviderModels?: (providerId: string) => Promise<unknown>;
  onRefreshSelectedProviderModels?: (providerId: string) => Promise<void>;
  hasSavedProviders?: boolean;
  deviceKeys?: ProviderSettingsPort["deviceKeys"];
  onConnectProvider: () => void;
  onManageAgents?: () => void;
  onManageModels: () => void;
  isLoading?: boolean;
  disabled?: boolean;
  isHydratingVisibleModels?: boolean;
}

/**
 * Internal representation of a grouped provider + models
 */
interface ProviderGroup {
  providerId: string;
  displayName: string;
  models: ProviderModelOption[];
  isModelListLoaded: boolean;
  hasMore: boolean;
  busy: boolean;
}

interface EffectiveSelection {
  providerId: string | null;
  modelId: string | null;
}

function formatProviderDisplayName(
  providerId: string,
  displayName: string,
): string {
  return providerId === AXIS_PROVIDER_ID ? "Axis (Free)" : displayName;
}

function resolveEffectiveSelection(
  catalog: ProviderRegistryEntry[],
  providerModels: Record<string, ProviderModelOption[]>,
  selectedProviderId: string | null,
  selectedModelId: string | null,
  policy: ProviderProductPolicy,
): EffectiveSelection {
  if (selectedProviderId && selectedModelId) {
    if (
      isValidExplicitSelection(
        providerModels,
        selectedProviderId,
        selectedModelId,
      )
    ) {
      return { providerId: selectedProviderId, modelId: selectedModelId };
    }
    if (
      shouldPreservePendingSelection(
        providerModels,
        selectedProviderId,
        selectedModelId,
      ) &&
      hasProvider(catalog, selectedProviderId)
    ) {
      return { providerId: selectedProviderId, modelId: selectedModelId };
    }
    return resolveAxisDefaultSelection(catalog, providerModels, policy);
  }

  if (
    isValidExplicitSelection(
      providerModels,
      selectedProviderId,
      selectedModelId,
    )
  ) {
    return { providerId: selectedProviderId, modelId: selectedModelId };
  }

  if (selectedProviderId && hasProvider(catalog, selectedProviderId)) {
    return {
      providerId: selectedProviderId,
      modelId: null,
    };
  }

  return resolveAxisDefaultSelection(catalog, providerModels, policy);
}

function isValidExplicitSelection(
  providerModels: Record<string, ProviderModelOption[]>,
  selectedProviderId: string | null,
  selectedModelId: string | null,
): boolean {
  if (!selectedProviderId || !selectedModelId) {
    return false;
  }
  const models = providerModels[selectedProviderId] ?? [];
  return models.some((model) => model.id === selectedModelId);
}

function shouldPreservePendingSelection(
  providerModels: Record<string, ProviderModelOption[]>,
  selectedProviderId: string,
  selectedModelId: string,
): boolean {
  if (!selectedProviderId || !selectedModelId) {
    return false;
  }

  if (
    !Object.prototype.hasOwnProperty.call(providerModels, selectedProviderId)
  ) {
    return true;
  }

  return !(providerModels[selectedProviderId] ?? []).some(
    (model) => model.id === selectedModelId,
  );
}

function hasProvider(
  catalog: ProviderRegistryEntry[],
  providerId: string,
): boolean {
  return catalog.some((entry) => entry.providerId === providerId);
}

function resolveAxisDefaultSelection(
  catalog: ProviderRegistryEntry[],
  providerModels: Record<string, ProviderModelOption[]>,
  policy: ProviderProductPolicy,
): EffectiveSelection {
  if (!canShowProviderInPrimaryUi(policy, AXIS_PROVIDER_ID)) {
    return { providerId: null, modelId: null };
  }

  const axisProvider = catalog.find(
    (entry) => entry.providerId === AXIS_PROVIDER_ID,
  );
  const axisModels = providerModels[AXIS_PROVIDER_ID] ?? [];
  if (!axisProvider || axisModels.length === 0) {
    return { providerId: null, modelId: null };
  }

  const defaultModelId = axisProvider.defaultModelId ?? axisModels[0]?.id;
  if (!defaultModelId) {
    return { providerId: null, modelId: null };
  }
  const matchedModel = axisModels.find((model) => model.id === defaultModelId);
  const effectiveModelId = matchedModel?.id ?? axisModels[0]?.id ?? null;
  if (!effectiveModelId) {
    return { providerId: null, modelId: null };
  }
  return {
    providerId: AXIS_PROVIDER_ID,
    modelId: effectiveModelId,
  };
}

function buildConnectedProviderIds(
  credentials: ReadonlyArray<Pick<ProviderCredential, "providerId">>,
): Set<string> {
  return new Set(credentials.map((credential) => credential.providerId));
}

export function ModelPickerPopover({
  openRequest,
  policy,
  catalog,
  credentials,
  providerModels,
  visibleModelIds,
  selectedProviderId,
  selectedModelId,
  getProviderPage,
  onSelectModel,
  harnesses = [],
  harnessChoice,
  onHarnessChoice,
  reasoning: nativeReasoning,
  onLoadMoreSelectedProviderModels,
  onEnsureSelectedProviderModels,
  onRefreshSelectedProviderModels,
  hasSavedProviders,
  deviceKeys,
  onConnectProvider,
  onManageAgents,
  onManageModels,
  isLoading = false,
  disabled = false,
  isHydratingVisibleModels = false,
}: ModelPickerPopoverProps): React.ReactElement {
  const [isOpen, setIsOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const openCloudDraft = React.useContext(OpenCloudDraft);
  const snapshot = React.useContext(ComposerSnapshot);
  const history = React.useContext(HandoffHistory);
  const [browsedHarnessId, setBrowsedHarnessId] = useState<string | null>(null);
  const [providerFilter, setProviderFilter] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [savingFavorite, setSavingFavorite] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const pickerId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverContentRef = useRef<HTMLDivElement>(null);
  const triggerButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const modelListRef = useRef<HTMLDivElement>(null);
  const reasoningRef = useRef<HTMLElement>(null);
  const local = useLocalAgentHandoff();
  const preferred = useDevicePreference("preferredHarness");
  const browsedHarness = harnesses.find((item) => item.id === browsedHarnessId);
  const isFavorite = useModelFavorites();
  const favorites = new Set(browsedHarness?.favorites);
  const matchingHarnessModels = browsedHarness?.models?.filter(model =>
    (!favoritesOnly || favorites.has(model.id)) && (model.name + " " + model.id).toLowerCase().includes(searchQuery.trim().toLowerCase()));
  const chosenHarness = harnesses.find(item => item.id === harnessChoice?.harnessId);
  const chosenModel = chosenHarness?.models?.find(model => model.id === harnessChoice?.modelId);
  const reasoning = chosenModel && harnessChoice ? {
    efforts: chosenModel.efforts, value: harnessChoice.effort ?? "default",
    disabled: !onHarnessChoice,
    onChange: (value: string) => onHarnessChoice?.({ ...harnessChoice, effort: value === "default" ? undefined : value }),
  } : harnessChoice ? undefined : nativeReasoning;
  const connectedProviderIds = useMemo(
    () => buildConnectedProviderIds(credentials),
    [credentials],
  );
  const needsProvider = connectedProviderIds.size === 0 &&
    (policy.isByokFirstProduction || !providerModels[AXIS_PROVIDER_ID]?.length);
  const firstRun = needsProvider && !isLoading && !openCloudDraft && !harnesses.length && !harnessChoice;
  const availableKeys = deviceKeys && deviceKeys.providers.length > 0 && <>
    <p className={firstRun ? "px-3 py-2 text-xs text-zinc-400" : "hidden px-2 pt-3 text-xs text-zinc-400 @[38rem]:block"}>
      Saved on this device
    </p>
    {deviceKeys.providers.map(({ providerId, displayName }) => <button key={providerId} type="button"
      aria-haspopup="dialog" aria-label={"Use " + displayName + " device key in Cloud"}
      title={"Save an encrypted copy in " + deviceKeys.workspaceLabel}
      className={firstRun ? "ui-popover-item gap-3 py-3!" : "ui-popover-item w-auto! shrink-0 gap-2 @[38rem]:shrink"}
      disabled={disabled || selecting || Boolean(deviceKeys.pendingProviderId)}
      onClick={() => deviceKeys.requestCopy(providerId)}>
      <ProviderIcon providerId={providerId} className="size-4!" />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate">{displayName}</span>
        <small className="block truncate text-xs text-zinc-400">
          {deviceKeys.pendingProviderId === providerId ? "Connecting…" : "Use in Cloud"}
        </small>
      </span>
      <Cloud size={14} aria-hidden="true" />
    </button>)}
  </>;
  const pickerWidth = firstRun ? 392 : 696;
  const popoverPosition = useViewportPopoverPosition(
    isOpen && !disabled,
    triggerButtonRef,
    popoverContentRef,
    {
      align: "auto",
      placement: "above",
      viewportPadding: 12,
      gap: 8,
      preferredWidth: pickerWidth,
      minWidth: pickerWidth,
    },
  );
  const closePopover = useCallback(() => setIsOpen(false), []);
  const dismissRefs = useMemo(() => [popoverContentRef], []);
  useOutsideDismiss(popoverRef, isOpen && !disabled, closePopover, {
    additionalRefs: dismissRefs,
    escapeFocusRef: triggerButtonRef,
  });

  useEffect(() => {
    if (disabled) closePopover();
  }, [closePopover, disabled]);

  const effectiveSelection = useMemo(
    () => resolveEffectiveSelection(catalog, providerModels, selectedProviderId, selectedModelId, policy),
    [catalog, providerModels, selectedProviderId, selectedModelId, policy],
  );
  const activeProviderId = effectiveSelection.providerId &&
    (effectiveSelection.providerId === AXIS_PROVIDER_ID || connectedProviderIds.has(effectiveSelection.providerId)) &&
    canShowProviderInPrimaryUi(policy, effectiveSelection.providerId) ? effectiveSelection.providerId : null;
  const activeModelId = activeProviderId && effectiveSelection.modelId &&
    visibleModelIds[activeProviderId]?.has(effectiveSelection.modelId) !== false
    ? effectiveSelection.modelId : null;
  const activeModel = activeProviderId
    ? providerModels[activeProviderId]?.find((model) => model.id === activeModelId)
    : undefined;
  const activeProvider = activeProviderId
    ? catalog.find((entry) => entry.providerId === activeProviderId)
    : undefined;
  const activeModelLabel = harnessChoice ? chosenModel?.name ?? harnessChoice.modelId : activeModel ? formatModelDisplayName(activeModel) : activeModelId;
  const sourceLabel = chosenHarness?.label ?? harnessChoice?.harnessId ?? activeProvider?.displayName;
  const showPendingModel = (!providerFilter || activeProviderId === providerFilter) && !harnessChoice && activeModelId && activeProvider && !activeModel &&
    (!favoritesOnly || isFavorite(activeProvider.providerId, activeModelId)) &&
    canShowProviderInPrimaryUi(policy, activeProvider.providerId) &&
    (!searchQuery.trim() || [activeModelId, activeProvider.displayName].some((value) =>
      value.toLowerCase().includes(searchQuery.trim().toLowerCase()),
    ));
  const effort = reasoning && reasoning.value !== "default" && reasoning.efforts.includes(reasoning.value)
    ? reasoning.value
    : "default";
  const loadingLabel = isHydratingVisibleModels ? "Loading selected models…" : "Loading models…";
  const triggerLabel = isLoading && !harnessChoice
    ? loadingLabel
    : activeModelLabel ?? (needsProvider && hasSavedProviders ? "Saved providers" : "Select model");
  const modelEffortLabel = activeModelLabel && !isLoading && effort !== "default" ? formatEffort(effort) : null;
  const tooltipLabel = [sourceLabel, triggerLabel].filter(Boolean).join(" · ");

  const sources = useMemo(() => catalog.filter(entry =>
    canShowProviderInPrimaryUi(policy, entry.providerId) &&
    (entry.providerId === AXIS_PROVIDER_ID || connectedProviderIds.has(entry.providerId))),
    [catalog, connectedProviderIds, policy]);
  const selectedSource = sources.find(entry => entry.providerId === providerFilter);
  const browsingSelection = browsedHarness?.id === harnessChoice?.harnessId &&
    (!selectedSource || selectedSource.providerId === activeProviderId);
  const filteredGroups = useMemo((): ProviderGroup[] => {
    if (!isOpen || browsedHarness) return [];
    const query = searchQuery.trim().toLowerCase();
    return sources.flatMap((entry) => {
      const { providerId } = entry;
      if (selectedSource && selectedSource !== entry) return [];
      const models = providerModels[providerId] ?? [];
      const displayName = formatProviderDisplayName(providerId, entry.displayName);
      const providerMatches = displayName.toLowerCase().includes(query);
      const visible = visibleModelIds[providerId];
      const matches = models.filter((model) =>
        (!visible || visible.has(model.id)) &&
        (!favoritesOnly || isFavorite(providerId, model.id)) &&
        (providerMatches || formatModelDisplayName(model).toLowerCase().includes(query) || model.name.toLowerCase().includes(query) || model.id.toLowerCase().includes(query)),
      );
      const page = getProviderPage?.(providerId);
      const hasMore = Boolean(page?.hasMore && onLoadMoreSelectedProviderModels);
      if (!hasMore && matches.length === 0 && (favoritesOnly || models.length > 0 || !providerMatches)) return [];
      return [{
        providerId,
        displayName,
        models: matches,
        hasMore,
        busy: Boolean(page?.busy),
        isModelListLoaded: Object.prototype.hasOwnProperty.call(providerModels, providerId),
      }];
    }).sort((first, second) => Number(second.providerId === AXIS_PROVIDER_ID) - Number(first.providerId === AXIS_PROVIDER_ID));
  }, [isOpen, browsedHarness, getProviderPage, onLoadMoreSelectedProviderModels, sources, selectedSource, providerModels, searchQuery, visibleModelIds, favoritesOnly, isFavorite]);

  const inventoryProviderId = selectedSource?.providerId ?? activeProviderId;
  useEffect(() => {
    if (!isOpen || browsedHarness || !inventoryProviderId || !onEnsureSelectedProviderModels) return;
    let active = true;
    void onEnsureSelectedProviderModels(inventoryProviderId).catch(() => {
      if (active) setSelectionError("Couldn’t load models. Refresh this provider to retry.");
    });
    return () => { active = false; };
  }, [browsedHarness, inventoryProviderId, isOpen, onEnsureSelectedProviderModels]);

  const popoverVisible = popoverPosition.visibility === "visible";
  useEffect(() => {
    if (isOpen && popoverVisible && !isLoading) {
      if (firstRun) popoverContentRef.current?.querySelector("button")?.focus({ preventScroll: true });
      if (modelListRef.current) modelListRef.current.scrollTop = 0;
      searchInputRef.current?.focus({ preventScroll: true });
    }
  }, [browsedHarnessId, providerFilter, isLoading, isOpen, popoverVisible, firstRun]);

  function togglePopover() {
    if (!isOpen) {
      setSearchQuery("");
      setBrowsedHarnessId(harnessChoice?.harnessId ?? null);
      setProviderFilter(null);
      setFavoritesOnly(false);
      setSelectionError(null);
    }
    setIsOpen(!isOpen);
  }

  function browse(id: string | null, provider: string | null = null) {
    setProviderFilter(provider);
    setBrowsedHarnessId(id);
    setFavoritesOnly(false);
    setSearchQuery("");
    setSelectionError(null);
  }

  const previousOpenRequest = useRef(openRequest);
  useEffect(() => {
    if (previousOpenRequest.current === openRequest) return;
    previousOpenRequest.current = openRequest;
    if (!disabled && !isOpen) triggerButtonRef.current?.click();
  }, [openRequest, disabled, isOpen]);

  function focusReasoning() {
    const panel = reasoningRef.current;
    (panel?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:not(:disabled)') ??
      panel?.querySelector<HTMLButtonElement>("button:not(:disabled)"))?.focus();
  }

  async function selectModel(providerId: string, modelId: string, focusEffort = false) {
    if (selecting) return;
    // An implicit model is still a choice the host may need to persist.
    if (!harnessChoice && focusEffort && selectedProviderId === providerId && selectedModelId === modelId) {
      focusReasoning();
      return;
    }
    setSelecting(true);
    setSelectionError(null);
    try {
      const result = await onSelectModel(providerId, modelId);
      if (result === "close") return closePopover();
      onHarnessChoice?.(undefined);
      if (focusEffort) requestAnimationFrame(focusReasoning);
    } catch {
      setSelectionError("Could not select that model. Try again.");
    } finally {
      setSelecting(false);
    }
  }

  async function toggleAgentFavorite(harness: ModelPickerHarness, model: string) {
    if (!harness.toggleFavorite || savingFavorite) return;
    setSavingFavorite(true);
    setSelectionError(null);
    try {
      await harness.toggleFavorite(model);
    } catch {
      setSelectionError("Couldn’t update this agent’s favorites. Try again.");
    } finally {
      setSavingFavorite(false);
    }
  }

  async function loadMore(group: ProviderGroup) {
    if (!onLoadMoreSelectedProviderModels || group.busy) return;
    setSelectionError(null);
    try {
      await onLoadMoreSelectedProviderModels(group.providerId);
    } catch {
      setSelectionError("Couldn’t load more " + group.displayName + " models. Try again.");
    }
  }

  function modelButtons() {
    return Array.from(modelListRef.current?.querySelectorAll<HTMLButtonElement>("button[data-model-choice]:not(:disabled)") ?? []);
  }

  function openSettings(action: () => void) {
    if (selecting) return;
    closePopover();
    action();
  }

  return (
    <div ref={popoverRef} className="relative min-w-0 max-w-full">
      {local.dialog}
      <button
        ref={triggerButtonRef}
        type="button"
        disabled={disabled}
        onClick={togglePopover}
        className="lc-composer-model-trigger inline-flex h-8 min-w-0 max-w-[min(18rem,100%,calc(100vw-6rem))] items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-zinc-300 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white/80 disabled:opacity-50"
        aria-label="Open model picker" aria-description={tooltipLabel}
        aria-haspopup="dialog"
        aria-expanded={isOpen && !disabled}
        aria-controls={isOpen && !disabled ? pickerId : undefined}
        title={modelEffortLabel ? `${tooltipLabel} · ${modelEffortLabel}` : tooltipLabel}
      >
        {(chosenHarness || activeProviderId) && !isLoading ? <ProviderIcon providerId={chosenHarness?.icon ?? activeProviderId!} className="size-5!" /> : null}
        {chosenHarness && <span className="shrink-0 text-zinc-400">{chosenHarness.label} /</span>}
        <span className="lc-composer-model-label min-w-0 truncate">{triggerLabel}</span>
        {modelEffortLabel ? (
          <span className="shrink-0 text-zinc-400">{modelEffortLabel}</span>
        ) : null}
        <ChevronDown size={13} aria-hidden="true" className="shrink-0 text-zinc-500" />
      </button>

      {isOpen && !disabled && typeof document !== "undefined"
        ? createPortal(
          <div ref={popoverContentRef} className="fixed z-50 @container" style={popoverPosition}>
            <div
              id={pickerId}
              role="dialog"
              aria-label="Model picker"
              data-testid="model-picker-popover"
              className="lc-model-picker ui-surface-popover flex min-h-0 flex-col overflow-hidden rounded-xl text-sm"
              style={{ maxHeight: `min(30rem, ${popoverPosition.maxHeight ?? 384}px)` }}
            >
              {deviceKeys?.error && <p role="alert" className="px-3 py-2 text-xs text-red-300">{deviceKeys.error}</p>}
              {firstRun ? <div className="overflow-auto p-2">
                {availableKeys}
                <p className="px-3 py-2 text-xs font-medium text-zinc-400">Choose a model source</p>
                <button type="button" className="ui-popover-item gap-3 py-3!" onClick={() => openSettings(onConnectProvider)}>
                  <LegionCodeMark className="size-5 shrink-0" />
                  <span className="flex-1 text-left">
                    <strong className="block font-medium text-zinc-100">LegionCode</strong>
                    <span className="text-zinc-400">{hasSavedProviders ? "Unlock saved providers" : "Connect a provider with your API key"}</span>
                  </span>
                  <ChevronRight size={15} />
                </button>
                {onManageAgents && <button type="button" className="ui-popover-item gap-3 py-3!" onClick={() => openSettings(onManageAgents)}>
                  <Bot size={18} className="shrink-0" />
                  <span className="flex-1 text-left">
                    <strong className="block font-medium text-zinc-100">Coding agents</strong>
                    <span className="text-zinc-400">Use a subscription, CLI or ACP agent</span>
                  </span>
                  <ChevronRight size={15} />
                </button>}
                <div className="mt-1 border-t ui-muted-divider pt-1">
                  <button type="button" className="ui-popover-item gap-3" onClick={() => openSettings(onManageModels)}>
                    <SlidersHorizontal size={16} /> Manage models
                  </button>
                </div>
              </div> : <>
              <div className="grid min-h-0 grid-cols-1 overflow-y-auto @[38rem]:grid-cols-[11rem_minmax(0,1fr)_11rem] @[38rem]:overflow-hidden">
                <nav aria-label="Model sources" className="flex gap-1 bg-white/[0.018] overflow-auto border-b ui-muted-divider p-2 @[38rem]:flex-col @[38rem]:border-b-0 @[38rem]:border-r">
                  <button
                    type="button"
                    aria-pressed={!browsedHarness && !selectedSource}
                    disabled={selecting} onClick={() => browse(null)}
                    className="ui-popover-item w-auto! shrink-0 gap-2 aria-pressed:bg-white/10 aria-pressed:text-white @[38rem]:shrink"
                  >
                    <LegionCodeMark className="size-4 shrink-0" />
                    <span className="text-left">LegionCode<small className="hidden text-xs text-zinc-400 @[38rem]:block">API keys</small></span>
                  </button>
                  {sources.map(source => <button key={source.providerId} type="button"
                    className="ui-popover-item w-auto! shrink-0 gap-2 aria-pressed:bg-white/10 aria-pressed:text-white @[38rem]:shrink"
                    disabled={selecting} aria-pressed={!browsedHarness && selectedSource === source}
                    onClick={() => browse(null, source.providerId)}>
                    <ProviderIcon providerId={source.providerId} className="size-4!" />
                    <span className="truncate" title={source.displayName}>{source.displayName}</span>
                  </button>)}
                  {availableKeys}
                  {(openCloudDraft || harnesses.length > 0) && <p className="hidden px-2 pb-1 pt-3 text-xs font-medium text-zinc-400 @[38rem]:block">Coding agents</p>}
                  {openCloudDraft && (
                    <button type="button" disabled={selecting} aria-haspopup="dialog"
                      className="ui-popover-item w-auto! shrink-0 gap-2 disabled:opacity-50 @[38rem]:shrink"
                      onClick={() => openSettings(() => openCloudDraft(snapshot(), history(), onManageAgents))}>
                      <Cloud size={16} aria-hidden="true" />
                      Cloud agents
                    </button>
                  )}
                  {harnesses.slice().sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred)).map((harness) => (
                    <button
                      key={harness.id}
                      type="button"
                      aria-pressed={browsedHarness?.id === harness.id}
                      disabled={selecting} onClick={() => browse(harness.id)}
                      className="ui-popover-item w-auto! shrink-0 gap-2 aria-pressed:bg-white/10 aria-pressed:text-white @[38rem]:shrink"
                    >
                      <ProviderIcon providerId={harness.icon} className="size-4!" />
                      <span className="truncate" title={harness.label}>{harness.label}</span>
                    </button>
                  ))}
                </nav>

                {browsedHarness ? (
                  <section aria-label={browsedHarness.label} className="flex min-h-0 min-w-0 flex-col">
                    {browsedHarness.openTerminal && (
                      <div className="border-b ui-muted-divider px-3 py-2">
                        <button type="button" className="ui-popover-item px-2 py-1 text-sm"
                          onClick={() => {
                            const choice = harnessChoice?.harnessId === browsedHarness.id ? harnessChoice : undefined;
                            closePopover();
                            local.open(browsedHarness, choice);
                          }} aria-haspopup="dialog">
                          Hand off to {browsedHarness.label} in terminal
                        </button>
                      </div>
                    )}
                    <div className="flex h-11 shrink-0 items-center gap-2 border-b ui-muted-divider px-3">
                      <Search size={16} className="text-zinc-500" />
                      <input ref={searchInputRef} type="search" aria-label="Search harness models" placeholder="Search models"
                        className="min-w-0 flex-1 bg-transparent outline-none" value={searchQuery}
                        onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); modelButtons()[0]?.focus(); } }}
                        onChange={event => setSearchQuery(event.target.value)} />
                      {(favoritesOnly || favorites.size > 0 || browsedHarness.toggleFavorite) && <button type="button" className="lc-model-star" aria-label="Favorites only" title="Favorites only" aria-pressed={favoritesOnly}
                        onClick={() => setFavoritesOnly(!favoritesOnly)}><Star size={15} fill={favoritesOnly ? "currentColor" : "none"} /></button>}
                    </div>
                    {selectionError && <p role="alert" className="px-3 pt-2 text-zinc-300">{selectionError}</p>}
                    <div ref={modelListRef} className="max-h-48 @[38rem]:max-h-none min-h-24 overflow-y-auto overscroll-contain p-2">
                      {matchingHarnessModels?.map(model => (
                        <div key={model.id} className="flex items-center gap-1">
                        <button type="button" data-model-choice disabled={!onHarnessChoice || selecting}
                          aria-pressed={harnessChoice?.harnessId === browsedHarness.id && harnessChoice.modelId === model.id}
                          onKeyDown={event => {
                            if (event.key === "ArrowRight") {
                              event.preventDefault();
                              event.currentTarget.click();
                              requestAnimationFrame(focusReasoning);
                            } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                              event.preventDefault();
                              const rows = modelButtons();
                              const next = rows.indexOf(event.currentTarget) + (event.key === "ArrowDown" ? 1 : -1);
                              (next < 0 ? searchInputRef.current : rows[next])?.focus();
                            }
                          }}
                          title={model.id} className="ui-popover-item min-w-0 flex-1 gap-2 aria-pressed:bg-white/10"
                          onClick={() => onHarnessChoice?.({ harnessId: browsedHarness.id, modelId: model.id,
                            effort: harnessChoice?.harnessId === browsedHarness.id && harnessChoice.modelId === model.id ? harnessChoice.effort : undefined })}>
                          <ProviderIcon providerId={browsedHarness.icon} className="size-4!" />
                          <span className="truncate">{model.name}</span>
                          {!browsedHarness.toggleFavorite && favorites.has(model.id) && <Star size={12} aria-label="Favorite" />}
                          {browsedHarness.id === "opencode" && <small className="truncate text-zinc-400">{model.id.split("/")[0]}</small>}
                          {harnessChoice?.harnessId === browsedHarness.id && harnessChoice.modelId === model.id && <Check size={14} className="ml-auto shrink-0" />}
                        </button>
                        {browsedHarness.toggleFavorite && <button type="button" className="lc-model-star"
                          disabled={savingFavorite} aria-label={"Favorite " + model.name + " in " + browsedHarness.label}
                          aria-pressed={favorites.has(model.id)} onClick={() => void toggleAgentFavorite(browsedHarness, model.id)}>
                          <Star size={14} fill={favorites.has(model.id) ? "currentColor" : "none"} />
                        </button>}
                        </div>
                      ))}
                      {!browsedHarness.models?.length && <p role="status" className="px-2 py-3 text-zinc-400">{browsedHarness.unavailableReason}</p>}
                      {Boolean(browsedHarness.models?.length) && !matchingHarnessModels?.length && <p className="p-2 text-zinc-400">No matching models.</p>}
                    </div>
                  </section>
                ) : (
                  <section aria-label="Models" className="flex min-h-0 min-w-0 flex-col">
                    <div className="flex shrink-0 items-center gap-2 border-b ui-muted-divider px-3 focus-within:border-zinc-500">
                      <Search size={16} aria-hidden="true" className="shrink-0 text-zinc-500" />
                      <input
                        ref={searchInputRef}
                        type="search"
                        aria-label="Search models"
                        placeholder="Search models or providers"
                        value={searchQuery}
                        onChange={(event) => setSearchQuery(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "ArrowDown") {
                            event.preventDefault();
                            modelButtons()[0]?.focus();
                          }
                        }}
                        className="h-11 min-w-0 flex-1 bg-transparent text-zinc-100 outline-none placeholder:text-zinc-500"
                      />
                      <button type="button" className="lc-model-star" aria-label="Favorites only" title="Favorites only"
                        aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(!favoritesOnly)}>
                        <Star size={15} fill={favoritesOnly ? "currentColor" : "none"} />
                      </button>
                    </div>
                    {selectionError ? <p role="alert" className="px-3 pt-2 text-zinc-300">{selectionError}</p> : null}
                    <div
                      ref={modelListRef}
                      data-testid="model-picker-model-list"
                      className="max-h-48 min-h-24 flex-1 overflow-y-auto overscroll-contain p-2 @[38rem]:max-h-none"
                      aria-busy={isLoading || selecting || filteredGroups.some(group => group.busy) || isHydratingVisibleModels}
                    >
                      {isLoading || isHydratingVisibleModels ? (
                        <p role="status" className="px-2 py-3 text-zinc-400">{loadingLabel}</p>
                      ) : null}
                      {!isLoading && showPendingModel ? (
                        <div className="flex items-center gap-2 rounded-lg bg-white/10 px-2 py-2" title={activeModelId}>
                          <ProviderIcon providerId={activeProvider.providerId} className="size-5!" />
                          <span className="min-w-0 flex-1 truncate">{activeModelId}</span>
                          <Check size={15} aria-label="Selected" className="shrink-0" />
                        </div>
                      ) : null}
                      {!isLoading && !isHydratingVisibleModels && !showPendingModel && filteredGroups.length === 0 ? (
                        <p className="px-2 py-3 text-zinc-400">
                          {favoritesOnly && !searchQuery.trim()
                            ? "Star a visible model to find it here."
                            : searchQuery.trim()
                            ? "No models match your search."
                            : needsProvider
                              ? hasSavedProviders
                                ? "Open saved providers to reconnect and load models."
                                : "Connect an API provider to choose models."
                              : "No visible models. Check model visibility in Settings."}
                          {!searchQuery && !favoritesOnly && <button type="button" className="mt-3 block font-medium text-zinc-100 hover:underline"
                            onClick={() => openSettings(needsProvider ? onConnectProvider : onManageModels)}>
                            {needsProvider ? "Browse providers" : "Manage models"}
                          </button>}
                        </p>
                      ) : null}
                      {!isLoading ? filteredGroups.map((group) => (
                        <div key={group.providerId} className="space-y-0.5">
                          <div className="flex items-center gap-1.5 px-1 pt-2 pb-1 text-xs font-medium text-zinc-400">
                            <ProviderIcon providerId={group.providerId} className="size-5!" />
                            {group.displayName}
                            <span className="text-zinc-500">{group.models.length}</span>
                            {onRefreshSelectedProviderModels &&
                              <button type="button" className="ml-auto rounded p-1 hover:bg-white/10"
                                aria-label={"Refresh " + group.displayName + " models"} disabled={selecting || group.busy}
                                onClick={() => {
                                  setSelectionError(null);
                                  void onRefreshSelectedProviderModels(group.providerId).catch(() => setSelectionError("Couldn’t refresh models."));
                                }}>
                                <RefreshCw size={13} />
                              </button>}
                          </div>
                          {group.models.map((model) => {
                            const favorite = isFavorite(group.providerId, model.id);
                            const active = !harnessChoice && activeProviderId === group.providerId && activeModelId === model.id;
                            const available = isProviderModelAvailable(model);
                            const modelLabel = formatModelDisplayName(model);
                            return (
                              <div key={model.id} className="flex items-center gap-1">
                              <button
                                type="button"
                                data-model-choice
                                aria-pressed={active}
                                disabled={!available}
                                aria-disabled={selecting || undefined}
                                onClick={() => void selectModel(group.providerId, model.id)}
                                onKeyDown={(event) => {
                                  if (event.key === "ArrowRight") {
                                    event.preventDefault();
                                    void selectModel(group.providerId, model.id, true);
                                  }
                                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                                    event.preventDefault();
                                    const buttons = modelButtons();
                                    const index = buttons.indexOf(event.currentTarget);
                                    if (event.key === "ArrowUp" && index === 0) searchInputRef.current?.focus();
                                    else buttons[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
                                  }
                                }}
                                className="ui-popover-item min-w-0 flex-1 gap-1.5 disabled:opacity-45 aria-disabled:cursor-wait aria-pressed:bg-white/10 aria-pressed:text-white"
                                title={available ? `${modelLabel} · ${group.displayName} (${model.id})` : model.unavailableReason ?? "Unavailable"}
                              >
                                <span className="min-w-0 truncate">{modelLabel}</span>
                                {!available && <span className="text-xs text-zinc-500">Unavailable</span>}
                                {active ? <Check size={15} aria-hidden="true" className="ml-auto shrink-0 text-white" /> : null}
                              </button>
                              <button type="button" className="lc-model-star" aria-pressed={favorite}
                                aria-label={"Favorite " + modelLabel + " from " + group.displayName}
                                onClick={() => toggleModelFavorite(group.providerId, model.id)}>
                                <Star size={14} fill={favorite ? "currentColor" : "none"} />
                              </button>
                              </div>
                            );
                          })}
                          {group.hasMore ? (
                            <button type="button" className="ui-popover-item mt-1 w-full disabled:opacity-50"
                              aria-label={"Load more " + group.displayName + " models"}
                              onClick={() => void loadMore(group)} disabled={group.busy || selecting}>
                              {group.busy ? "Loading more…" : "Load more"}
                            </button>
                          ) : group.models.length === 0 ? (
                            <p className="px-2 py-2 text-zinc-400">
                              {group.displayName} · {group.isModelListLoaded ? "No models available." : "Loading models…"}
                            </p>
                          ) : null}
                        </div>
                      )) : null}
                    </div>
                  </section>
                )}

                <section
                  ref={reasoningRef}
                  aria-label="Reasoning"
                  className="min-w-0 overflow-y-auto border-t ui-muted-divider @[38rem]:border-l @[38rem]:border-t-0"
                >
                  <div className="border-b ui-muted-divider px-3 py-3">
                    <p className="font-medium">Reasoning</p>
                    {browsingSelection && activeModelLabel ? (
                      <p className="mt-0.5 truncate text-zinc-400" title={activeModelLabel}>{activeModelLabel}</p>
                    ) : null}
                  </div>
                  {browsingSelection && activeModelLabel && reasoning?.efforts.length ? (
                    <div className="grid grid-cols-2 gap-0.5 p-2 @[38rem]:grid-cols-1">
                      {(["default", ...reasoning.efforts] as const).map((option) => (
                        <button
                          key={option}
                          type="button"
                          aria-pressed={effort === option}
                          disabled={reasoning.disabled || selecting}
                          onClick={() => reasoning.onChange(option)}
                          className="ui-popover-item justify-between gap-2 disabled:opacity-50 aria-pressed:bg-white/10 aria-pressed:text-white"
                        >
                          {formatEffort(option)}
                          {effort === option ? <Check size={15} aria-hidden="true" /> : null}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="px-3 py-2.5 text-zinc-400">
                      {browsingSelection && activeModelLabel
                        ? "This model has no reasoning options."
                        : "Choose a model to see its options."}
                    </p>
                  )}
                  {browsingSelection && !harnessChoice && activeModel && activeProvider ? (
                    <details className="border-t ui-muted-divider px-3 py-2.5 text-zinc-400">
                      <summary className="cursor-pointer hover:text-white">Model details</summary>
                      <ModelPickerDetailsPanel model={activeModel} providerName={activeProvider.displayName} />
                    </details>
                  ) : null}
                </section>
              </div>

              <footer className="flex shrink-0 flex-wrap items-center justify-between gap-1 border-t ui-muted-divider p-2">
                {onManageAgents ? (
                  <button
                    type="button"
                    className="ui-popover-item w-auto! gap-2 disabled:opacity-50"
                    disabled={selecting}
                    onClick={() => openSettings(onManageAgents)}
                  >
                    <Plug size={15} aria-hidden="true" />
                    Coding agents
                  </button>
                ) : null}
                <div className="ml-auto flex flex-wrap gap-1">
                  <button
                    type="button"
                    className="ui-popover-item w-auto! gap-2 disabled:opacity-50"
                    disabled={selecting}
                    onClick={() => openSettings(onManageModels)}
                    aria-label="Manage model visibility"
                  >
                    <SlidersHorizontal size={15} aria-hidden="true" />
                    Manage models
                  </button>
                  <button
                    type="button"
                    className="ui-popover-item w-auto! gap-2 disabled:opacity-50"
                    disabled={selecting}
                    onClick={() => openSettings(onConnectProvider)}
                    aria-label={hasSavedProviders ? "Manage saved providers" : "Connect provider"}
                    title={hasSavedProviders ? "Manage saved providers" : "Connect an API provider"}
                  >
                    <KeyRound size={15} aria-hidden="true" />
                    API providers
                  </button>
                </div>
              </footer>
              </>}
            </div>
          </div>,
          document.body,
        )
        : null}
    </div>
  );
}

function formatEffort(value: ReasoningEffort | "default"): string {
  if (value === "xhigh") return "Extra high";
  return value.charAt(0).toUpperCase() + value.slice(1);
}
