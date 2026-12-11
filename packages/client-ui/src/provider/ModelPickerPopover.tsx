import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ComposerDraftText, OpenCloudDraft } from "../harness/CloudAgentProvider.js";
import { createPortal } from "react-dom";
import {
  Check,
  Cloud,
  ChevronDown,
  Plug,
  Plus,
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
  type ModelPickerModelsMetadata as ProviderModelsMetadata,
} from "./modelPickerTypes.js";
import { isProviderModelAvailable } from "./providerModelAvailability.js";
import { formatModelDisplayName } from "./modelDisplayName.js";
import { ModelPickerDetailsPanel } from "./ModelPickerDetailsPanel.js";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { LegionCodeMark } from "../LegionCodeMark.js";
import { ProviderIcon } from "./ProviderIcon.js";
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
  openTerminal?: (choice?: PickerHarnessChoice, draft?: string) => boolean;
  favorites?: readonly string[];
  models?: readonly { id: string; name: string; efforts: readonly string[] }[];
}
export interface PickerHarnessChoice { harnessId: string; modelId: string; effort?: string }


export interface ModelPickerPopoverProps {
  policy: ProviderProductPolicy;
  catalog: ProviderRegistryEntry[];
  credentials: ReadonlyArray<Pick<ProviderCredential, "providerId">>;
  providerModels: Record<string, ProviderModelOption[]>;
  visibleModelIds: Record<string, Set<string>>;
  selectedProviderId: string | null;
  selectedModelId: string | null;
  selectedModelView?: ProviderModelDiscoveryView;
  selectedProviderMetadata?: ProviderModelsMetadata | null;
  hasMoreSelectedProviderModels?: boolean;
  isLoadingMoreSelectedProviderModels?: boolean;
  isRefreshingSelectedProviderModels?: boolean;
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
  policy,
  catalog,
  credentials,
  providerModels,
  visibleModelIds,
  selectedProviderId,
  selectedModelId,
  hasMoreSelectedProviderModels = false,
  isLoadingMoreSelectedProviderModels = false,
  onSelectModel,
  harnesses = [],
  harnessChoice,
  onHarnessChoice,
  reasoning: nativeReasoning,
  onLoadMoreSelectedProviderModels,
  onEnsureSelectedProviderModels,
  hasSavedProviders,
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
  const draftText = React.useContext(ComposerDraftText);
  const [browsedHarnessId, setBrowsedHarnessId] = useState<string | null>(null);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const pickerId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const popoverContentRef = useRef<HTMLDivElement>(null);
  const triggerButtonRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const modelListRef = useRef<HTMLDivElement>(null);
  const reasoningRef = useRef<HTMLElement>(null);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const browsedHarness = harnesses.find((item) => item.id === browsedHarnessId);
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
  const popoverPosition = useViewportPopoverPosition(
    isOpen && !disabled,
    triggerButtonRef,
    popoverContentRef,
    {
      align: "auto",
      placement: "above",
      viewportPadding: 12,
      gap: 8,
      preferredWidth: 608,
      minWidth: 608,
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

  const connectedProviderIds = useMemo(
    () => buildConnectedProviderIds(credentials),
    [credentials],
  );
  const effectiveSelection = useMemo(
    () => resolveEffectiveSelection(catalog, providerModels, selectedProviderId, selectedModelId, policy),
    [catalog, providerModels, selectedProviderId, selectedModelId, policy],
  );
  const activeProviderId = effectiveSelection.providerId;
  const activeModelId = effectiveSelection.modelId;
  const activeModel = activeProviderId
    ? providerModels[activeProviderId]?.find((model) => model.id === activeModelId)
    : undefined;
  const activeProvider = activeProviderId
    ? catalog.find((entry) => entry.providerId === activeProviderId)
    : undefined;
  const activeModelLabel = harnessChoice ? chosenModel?.name ?? harnessChoice.modelId : activeModel ? formatModelDisplayName(activeModel) : activeModelId;
  // Retain the catalog name in the model list and on the trigger tooltip.
  const compactModelLabel = activeModelLabel?.replace(/^GPT[- ](\d[a-z\d.-]*)$/i, (_, version: string) =>
    version.replace(/-/g, " "),
  );
  const showPendingModel = activeModelId && activeProvider && !activeModel &&
    canShowProviderInPrimaryUi(policy, activeProvider.providerId) &&
    (!searchQuery.trim() || [activeModelId, activeProvider.displayName].some((value) =>
      value.toLowerCase().includes(searchQuery.trim().toLowerCase()),
    ));
  const effort = reasoning && reasoning.value !== "default" && reasoning.efforts.includes(reasoning.value)
    ? reasoning.value
    : "default";
  const loadingLabel = isHydratingVisibleModels ? "Loading selected models…" : "Loading models…";
  const needsProvider = connectedProviderIds.size === 0 &&
    (policy.isByokFirstProduction || !providerModels[AXIS_PROVIDER_ID]?.length);
  const triggerLabel = isLoading
    ? loadingLabel
    : compactModelLabel ?? (needsProvider
      ? hasSavedProviders ? "Saved providers" : "Connect Provider"
      : "Select model");
  const modelEffortLabel = !isLoading && effort !== "default" ? formatEffort(effort) : null;
  const tooltipLabel = isLoading ? loadingLabel : activeModelLabel ?? triggerLabel;

  const filteredGroups = useMemo((): ProviderGroup[] => {
    const query = searchQuery.trim().toLowerCase();
    return catalog.flatMap((entry) => {
      const { providerId } = entry;
      if (!canShowProviderInPrimaryUi(policy, providerId)) return [];
      const isConnected = providerId === AXIS_PROVIDER_ID || connectedProviderIds.has(providerId);
      const models = providerModels[providerId] ?? [];
      const displayName = formatProviderDisplayName(providerId, entry.displayName);
      const providerMatches = displayName.toLowerCase().includes(query);
      const visible = visibleModelIds[providerId];
      const matches = models.filter((model) =>
        (!visible || visible.has(model.id)) &&
        (providerMatches || model.name.toLowerCase().includes(query) || model.id.toLowerCase().includes(query)),
      );
      if (matches.length === 0 && !(isConnected && models.length === 0 && providerMatches)) return [];
      return [{
        providerId,
        displayName,
        models: matches,
        isModelListLoaded: Object.prototype.hasOwnProperty.call(providerModels, providerId),
      }];
    }).sort((first, second) => Number(second.providerId === AXIS_PROVIDER_ID) - Number(first.providerId === AXIS_PROVIDER_ID));
  }, [catalog, connectedProviderIds, policy, providerModels, searchQuery, visibleModelIds]);

  const inventoryProviderId = selectedProviderId ?? activeProviderId;
  useEffect(() => {
    if (!isOpen || !inventoryProviderId || !onEnsureSelectedProviderModels) return;
    void onEnsureSelectedProviderModels(inventoryProviderId).catch((error) => {
      console.error("[model-picker/load-selected] Failed to load selected provider models:", error);
    });
  }, [inventoryProviderId, isOpen, onEnsureSelectedProviderModels]);

  const popoverVisible = popoverPosition.visibility === "visible";
  useEffect(() => {
    if (isOpen && popoverVisible && !isLoading) {
      searchInputRef.current?.focus({ preventScroll: true });
    }
  }, [browsedHarnessId, isLoading, isOpen, popoverVisible]);

  function togglePopover() {
    if (!isOpen) {
      setSearchQuery("");
      setBrowsedHarnessId(harnessChoice?.harnessId ?? null);
      setFavoritesOnly(false);
      setSelectionError(null);
    }
    setIsOpen(!isOpen);
  }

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
      onHarnessChoice?.(undefined);
      if (result === "close") closePopover();
      else if (focusEffort) requestAnimationFrame(focusReasoning);
    } catch {
      setSelectionError("Could not select that model. Try again.");
    } finally {
      setSelecting(false);
    }
  }

  async function loadMore() {
    if (!inventoryProviderId || !onLoadMoreSelectedProviderModels) return;
    try {
      await onLoadMoreSelectedProviderModels(inventoryProviderId);
    } catch (error) {
      console.error("[model-picker/load-more] Failed to load more models:", error);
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
      <button
        ref={triggerButtonRef}
        type="button"
        disabled={disabled}
        onClick={togglePopover}
        className="lc-composer-model-trigger inline-flex h-8 min-w-0 max-w-[min(18rem,100%,calc(100vw-6rem))] items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-zinc-300 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-white/80 disabled:opacity-50"
        aria-label="Open model picker"
        aria-haspopup="dialog"
        aria-expanded={isOpen && !disabled}
        aria-controls={isOpen && !disabled ? pickerId : undefined}
        title={modelEffortLabel ? `${tooltipLabel} · ${modelEffortLabel}` : tooltipLabel}
      >
        {(chosenHarness || activeProviderId) && !isLoading ? <ProviderIcon providerId={chosenHarness?.icon ?? activeProviderId!} className="size-5!" /> : null}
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
              style={{ maxHeight: `min(24rem, ${popoverPosition.maxHeight ?? 384}px)` }}
            >
              <div className="grid min-h-0 grid-cols-1 overflow-y-auto @[31rem]:grid-cols-[9.25rem_minmax(0,1fr)_10.5rem] @[31rem]:overflow-hidden">
                <nav aria-label="Harnesses" className="flex gap-1 overflow-auto border-b ui-muted-divider p-2 @[31rem]:flex-col @[31rem]:border-b-0 @[31rem]:border-r">
                  <button
                    type="button"
                    aria-pressed={!browsedHarness}
                    onClick={() => {setBrowsedHarnessId(null); setSearchQuery("");}}
                    className="ui-popover-item w-auto! shrink-0 gap-2 aria-pressed:bg-white/10 aria-pressed:text-white @[31rem]:shrink"
                  >
                    <LegionCodeMark className="size-4 shrink-0" />
                    LegionCode
                  </button>
                  {openCloudDraft && (
                    <button type="button" disabled={selecting} aria-haspopup="dialog"
                      className="ui-popover-item w-auto! shrink-0 gap-2 disabled:opacity-50 @[31rem]:shrink"
                      onClick={() => openSettings(() => openCloudDraft(draftText?.current?.value ?? "", onManageAgents))}>
                      <Cloud size={16} aria-hidden="true" />
                      Cloud agents
                    </button>
                  )}
                  {harnesses.map((harness) => (
                    <button
                      key={harness.id}
                      type="button"
                      aria-pressed={browsedHarness?.id === harness.id}
                      onClick={() => {setBrowsedHarnessId(harness.id); setSearchQuery(""); setFavoritesOnly(false);}}
                      className="ui-popover-item w-auto! shrink-0 gap-2 aria-pressed:bg-white/10 aria-pressed:text-white @[31rem]:shrink"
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
                            if (!browsedHarness.openTerminal?.(choice)) return setLaunchError(browsedHarness.id);
                            setLaunchError(null);
                            setIsOpen(false);
                          }}>
                          Open {browsedHarness.label} in terminal
                        </button>
                        {launchError === browsedHarness.id && <p role="alert" className="text-xs text-zinc-400">
                          Choose a project with terminal access or close an unused terminal.
                        </p>}
                      </div>
                    )}
                    <div className="flex h-11 shrink-0 items-center gap-2 border-b ui-muted-divider px-3">
                      <Search size={16} className="text-zinc-500" />
                      <input ref={searchInputRef} type="search" aria-label="Search harness models" placeholder="Search models"
                        className="min-w-0 flex-1 bg-transparent outline-none" value={searchQuery}
                        onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); modelButtons()[0]?.focus(); } }}
                        onChange={event => setSearchQuery(event.target.value)} />
                      {favorites.size > 0 && <button type="button" aria-label="Favorites only" title="Favorites only" aria-pressed={favoritesOnly}
                        onClick={() => setFavoritesOnly(!favoritesOnly)}><Star size={15} fill={favoritesOnly ? "currentColor" : "none"} /></button>}
                    </div>
                    <div ref={modelListRef} className="min-h-24 overflow-y-auto overscroll-contain p-2">
                      {matchingHarnessModels?.map(model => (
                        <button type="button" key={model.id} data-model-choice disabled={!onHarnessChoice}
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
                          title={model.id} className="ui-popover-item gap-2 aria-pressed:bg-white/10"
                          onClick={() => onHarnessChoice?.({ harnessId: browsedHarness.id, modelId: model.id,
                            effort: harnessChoice?.harnessId === browsedHarness.id && harnessChoice.modelId === model.id ? harnessChoice.effort : undefined })}>
                          <ProviderIcon providerId={browsedHarness.icon} className="size-4!" />
                          <span className="truncate">{model.name}</span>
                          {favorites.has(model.id) && <Star size={12} aria-label="Favorite" />}
                          {browsedHarness.id === "opencode" && <small className="truncate text-zinc-400">{model.id.split("/")[0]}</small>}
                          {harnessChoice?.harnessId === browsedHarness.id && harnessChoice.modelId === model.id && <Check size={14} className="ml-auto shrink-0" />}
                        </button>
                      ))}
                      {!browsedHarness.models?.length && <p role="status" className="px-2 py-3 text-zinc-400">{browsedHarness.unavailableReason}</p>}
                      {Boolean(browsedHarness.models?.length) && !matchingHarnessModels?.length && <p className="p-2 text-zinc-400">No matching models.</p>}
                    </div>
                  </section>
                ) : (
                  <section aria-label="Models" className="flex min-h-0 min-w-0 flex-col">
                    <label className="flex shrink-0 items-center gap-2 border-b ui-muted-divider px-3 focus-within:border-zinc-500">
                      <Search size={16} aria-hidden="true" className="shrink-0 text-zinc-500" />
                      <input
                        ref={searchInputRef}
                        type="search"
                        aria-label="Search models"
                        placeholder="Search models"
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
                    </label>
                    {selectionError ? <p role="alert" className="px-3 pt-2 text-zinc-300">{selectionError}</p> : null}
                    <div
                      ref={modelListRef}
                      data-testid="model-picker-model-list"
                      className="max-h-48 min-h-24 flex-1 overflow-y-auto overscroll-contain p-2 @[31rem]:max-h-none"
                      aria-busy={isLoading || selecting || isLoadingMoreSelectedProviderModels || isHydratingVisibleModels}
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
                      {!isLoading && !showPendingModel && filteredGroups.length === 0 ? (
                        <p className="px-2 py-3 text-zinc-400">
                          {searchQuery.trim()
                            ? "No models match your search."
                            : needsProvider
                              ? hasSavedProviders
                                ? "Open saved providers to reconnect and load models."
                                : "Connect an API provider to choose models."
                              : "No models available yet."}
                        </p>
                      ) : null}
                      {!isLoading ? filteredGroups.map((group) => (
                        <div key={group.providerId} className="space-y-0.5">
                          {group.models.map((model) => {
                            const active = activeProviderId === group.providerId && activeModelId === model.id;
                            const available = isProviderModelAvailable(model);
                            const modelLabel = formatModelDisplayName(model);
                            return (
                              <button
                                key={model.id}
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
                                className="ui-popover-item w-full gap-1.5 disabled:opacity-45 aria-disabled:cursor-wait aria-pressed:bg-white/10 aria-pressed:text-white"
                                title={available ? `${modelLabel} · ${group.displayName} (${model.id})` : model.unavailableReason ?? "Unavailable"}
                              >
                                <ProviderIcon providerId={group.providerId} className="size-5!" />
                                <span className="min-w-0 truncate">{modelLabel}</span>
                                <span className="min-w-0 truncate text-zinc-500">{available ? group.displayName : "Unavailable"}</span>
                                {active ? <Check size={15} aria-hidden="true" className="ml-auto shrink-0 text-white" /> : null}
                              </button>
                            );
                          })}
                          {group.models.length === 0 ? (
                            <p className="px-2 py-2 text-zinc-400">
                              {group.displayName} · {group.isModelListLoaded ? "No models available." : "Loading models…"}
                            </p>
                          ) : null}
                        </div>
                      )) : null}
                      {hasMoreSelectedProviderModels && onLoadMoreSelectedProviderModels && !isLoading ? (
                        <button
                          type="button"
                          className="ui-popover-item mt-1 w-full disabled:opacity-50"
                          onClick={() => void loadMore()}
                          disabled={isLoadingMoreSelectedProviderModels}
                        >
                          {isLoadingMoreSelectedProviderModels ? "Loading more…" : "Load more"}
                        </button>
                      ) : null}
                    </div>
                  </section>
                )}

                <section
                  ref={reasoningRef}
                  aria-label="Reasoning"
                  className="min-w-0 overflow-y-auto border-t ui-muted-divider @[31rem]:border-l @[31rem]:border-t-0"
                >
                  <div className="border-b ui-muted-divider px-3 py-3">
                    <p className="font-medium">Reasoning</p>
                    {activeModelLabel ? (
                      <p className="mt-0.5 truncate text-zinc-400" title={activeModelLabel}>{compactModelLabel}</p>
                    ) : null}
                  </div>
                  {reasoning?.efforts.length ? (
                    <div className="grid grid-cols-2 gap-0.5 p-2 @[31rem]:grid-cols-1">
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
                      {activeModelLabel
                        ? "This model has no reasoning options."
                        : "Choose a model to see its options."}
                    </p>
                  )}
                  {!harnessChoice && activeModel && activeProvider ? (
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
                    Provider connections
                  </button>
                ) : null}
                <div className="ml-auto flex gap-1">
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
                    className="ui-popover-item w-auto! disabled:opacity-50"
                    disabled={selecting}
                    onClick={() => openSettings(onConnectProvider)}
                    aria-label={hasSavedProviders ? "Manage saved providers" : "Connect provider"}
                    title={hasSavedProviders ? "Manage saved providers" : "Connect an API provider"}
                  >
                    <Plus size={15} aria-hidden="true" />
                  </button>
                </div>
              </footer>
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
