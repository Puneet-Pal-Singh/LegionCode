/**
 * Manage Models Dialog - Model Visibility Curation
 *
 * Allows users to curate which models appear in the composer picker by
 * enabling/disabling models per provider.
 *
 * Features:
 * - Group models by provider
 * - Toggle visibility per model
 * - Search/filter models
 * - Preserve current selection validity
 */

import React, { useEffect, useId, useMemo, useState } from "react";
import { ChevronRight, Search, Plus } from "lucide-react";
import { type ProviderRegistryEntry } from "@repo/shared-types";
import type {
  ProviderSettingsCredential as ProviderCredential,
  ProviderSettingsModel as ProviderModelOption,
} from "./ProviderSettingsPort.js";
import {
  getProviderModelUnavailableReason,
  isProviderModelAvailable,
} from "./providerModelAvailability.js";
import { newestModelsFirst } from "./modelOrder.js";
import { formatModelDisplayName } from "./modelDisplayName.js";

/**
 * Provider group with visibility state
 */
interface ProviderGroup {
  providerId: string;
  displayName: string;
  models: ModelVisibilityRow[];
  discoveredCount: number;
  availableIds: string[];
  isModelListLoaded: boolean;
}

type ModelVisibilityRow = ProviderModelOption & { savedOnly?: true };

/**
 * Provider group with filtered models
 */
interface FilteredProviderGroup extends ProviderGroup {
  filteredModels: ModelVisibilityRow[];
}

const CONNECT_PROVIDER_BUTTON_CLASS =
  "inline-flex h-10 items-center gap-2 lc-dialog-button px-3 text-sm transition";
const VISIBILITY_ROW_CLASS =
  "grid grid-cols-[minmax(0,1fr)_2.5rem] items-center gap-4";

/**
 * Build provider groups from catalog, models, and visibility state
 */
function buildProviderGroups(
  catalog: ProviderRegistryEntry[],
  credentials: ProviderCredential[],
  providerModels: Record<string, ProviderModelOption[]>,
  visibleModelIds: Record<string, Set<string>>,
  loadingProviderModelIds: Record<string, boolean>,
): ProviderGroup[] {
  const connectedProviderIds = new Set(
    credentials.map((credential) => credential.providerId),
  );

  return catalog
    .filter(
      (entry) =>
        connectedProviderIds.has(entry.providerId) ||
        Boolean(visibleModelIds[entry.providerId]?.size) ||
        Object.prototype.hasOwnProperty.call(providerModels, entry.providerId),
    )
    .map((entry) => {
      const discovered = providerModels[entry.providerId] ?? [];
      const discoveredIds = new Set(discovered.map(({ id }) => id));
      const visible = visibleModelIds[entry.providerId];
      const savedOnly: ModelVisibilityRow[] = [...(visible ?? [])]
        .filter((id) => !discoveredIds.has(id))
        .map((id) => ({ id, name: id, savedOnly: true }));
      const models = newestModelsFirst([...discovered, ...savedOnly]);
      if (visible) models.sort((left, right) => Number(visible.has(right.id)) - Number(visible.has(left.id)));
      return {
        providerId: entry.providerId,
        displayName: entry.displayName,
        models,
        discoveredCount: discovered.length,
        availableIds: discovered.filter(isProviderModelAvailable).map(({ id }) => id),
        isModelListLoaded:
          Object.prototype.hasOwnProperty.call(
            providerModels,
            entry.providerId,
          ) && !loadingProviderModelIds[entry.providerId],
      };
    });
}

/**
 * Filter provider groups and models based on search query
 */
function filterProviderGroups(
  providerGroups: ProviderGroup[],
  searchQuery: string,
): FilteredProviderGroup[] {
  if (!searchQuery.trim()) {
    return providerGroups.map((group) => ({
      ...group,
      filteredModels: group.models,
    }));
  }

  const query = searchQuery.toLowerCase();
  return providerGroups
    .map((group) => ({
      ...group,
      filteredModels: group.displayName.toLowerCase().includes(query)
        ? group.models
        : group.models.filter(
            (model) =>
              model.name.toLowerCase().includes(query) ||
              model.id.toLowerCase().includes(query),
          ),
    }))
    .filter(
      (group) =>
        group.filteredModels.length > 0 ||
        group.displayName.toLowerCase().includes(query),
    );
}

function ConnectProviderButton({
  onConnectProvider,
}: {
  onConnectProvider: () => void;
}): React.ReactElement {
  return (
    <button
      onClick={onConnectProvider}
      className={CONNECT_PROVIDER_BUTTON_CLASS}
      type="button"
    >
      <Plus size={12} />
      Connect provider
    </button>
  );
}

/**
 * Props for ManageModelsDialog
 */
export interface ManageModelsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  catalog: ProviderRegistryEntry[];
  credentials: ProviderCredential[];
  providerModels: Record<string, ProviderModelOption[]>;
  visibleModelIds: Record<string, Set<string>>;
  loadingProviderModelIds: Record<string, boolean>;
  onLoadProviderModels?: (
    providerId: string,
    limit?: number,
  ) => Promise<unknown>;
  onToggleModelVisibility: (providerId: string, modelId: string) => void;
  onSetProviderVisibleModels: (providerId: string, modelIds: string[]) => void;
  onConnectProvider?: () => void;
  visibilityUnavailableReason?: string;
  visibilitySaveError?: string;
  guidanceBanner?: {
    title: string;
    description: string;
  } | null;
}

/**
 * ManageModelsDialog Component
 */
export function ManageModelsDialog({
  isOpen,
  onClose,
  catalog,
  credentials,
  providerModels,
  visibleModelIds,
  loadingProviderModelIds,
  onLoadProviderModels,
  onToggleModelVisibility,
  onSetProviderVisibleModels,
  onConnectProvider,
  guidanceBanner = null,
  visibilityUnavailableReason,
  visibilitySaveError,
}: ManageModelsDialogProps): React.ReactElement | null {
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedProviders, setExpandedProviders] = useState<Record<string, boolean>>({});
  const modelListPrefix = useId();

  useEffect(() => {
    if (!isOpen || !onLoadProviderModels) {
      return;
    }

    const connectedProviderIds = new Set(
      credentials.map((credential) => credential.providerId),
    );
    void Promise.allSettled(
      catalog
        .filter((entry) => connectedProviderIds.has(entry.providerId))
        .map((entry) => onLoadProviderModels(entry.providerId, 150)),
    );
  }, [catalog, credentials, isOpen, onLoadProviderModels]);

  // Build provider groups with visibility state
  const providerGroups = useMemo(() => {
    return buildProviderGroups(
      catalog,
      credentials,
      providerModels,
      visibleModelIds,
      loadingProviderModelIds,
    );
  }, [catalog, credentials, loadingProviderModelIds, providerModels, visibleModelIds]);

  // Filter groups and models based on search
  const filteredGroups = useMemo(() => {
    return filterProviderGroups(providerGroups, searchQuery);
  }, [providerGroups, searchQuery]);
  const expandByDefault = Boolean(searchQuery.trim()) || providerGroups.length === 1;

  if (!isOpen) return null;

  return (
    <div
      data-testid="manage-models-overlay"
      className="lc-dialog-backdrop fixed inset-0 z-50 flex items-center justify-center p-6"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
      role="presentation"
    >
      <div
        className="lc-dialog-surface flex max-h-[86vh] w-full max-w-4xl flex-col overflow-hidden"
        onClick={(event) => event.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="manage-models-title"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-6 px-7 pb-4 pt-6">
          <div className="space-y-1">
            <h2
              id="manage-models-title"
              className="text-xl font-semibold tracking-tight"
            >
              Manage models
            </h2>
            <p className="text-sm lc-dialog-muted">
              Customize which models appear in the model selector.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {onConnectProvider && (
              <ConnectProviderButton onConnectProvider={onConnectProvider} />
            )}
            <button
              onClick={onClose}
              className="flex size-9 items-center justify-center lc-dialog-icon transition"
              aria-label="Close"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="px-7 pb-4">
          {visibilityUnavailableReason ? (
            <p role="status" className="mb-4 text-sm lc-dialog-muted">
              {visibilityUnavailableReason}
            </p>
          ) : null}
          {visibilitySaveError ? (
            <p role="alert" className="mb-3 text-sm text-red-300">
              {visibilitySaveError}
            </p>
          ) : null}
          {guidanceBanner ? (
            <div className="mb-3 lc-dialog-inset px-4 py-3">
              <p className="text-sm font-medium">{guidanceBanner.title}</p>
              <p className="mt-1 text-sm lc-dialog-muted">
                {guidanceBanner.description}
              </p>
            </div>
          ) : null}
          <div className="relative">
            <Search
              size={16}
              className="absolute left-3 top-1/2 -translate-y-1/2 lc-dialog-muted"
            />
            <input
              type="text"
              placeholder="Search models"
              value={searchQuery}
              onChange={(event) => {
                setSearchQuery(event.target.value);
                setExpandedProviders({});
              }}
              className="lc-dialog-control h-11 w-full pl-9 pr-3 text-sm"
            />
          </div>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-auto px-7 pb-7">
          {filteredGroups.length === 0 ? (
            <div className="py-8 text-center lc-dialog-muted space-y-3">
              <p>
                {searchQuery
                  ? "No models match your search"
                  : "No providers connected"}
              </p>
              {!searchQuery && onConnectProvider && (
                <ConnectProviderButton onConnectProvider={onConnectProvider} />
              )}
            </div>
          ) : (
            <div className="space-y-6">
              {filteredGroups.map((group) => {
                const visibleSet = visibleModelIds[group.providerId];
                const filteredModels = group.filteredModels;
                const enabledCount = visibleSet?.size ?? group.availableIds.length;
                const isProviderVisible = enabledCount > 0;
                const canToggleProviderVisibility = isProviderVisible || group.availableIds.length > 0;
                const isExpanded = expandedProviders[group.providerId] ?? expandByDefault;
                const modelListId = `${modelListPrefix}-${group.providerId}`;

                return (
                  <section key={group.providerId} className="space-y-2.5">
                    {/* Provider Header */}
                    <div className={`${VISIBILITY_ROW_CLASS} px-2 py-1`}>
                      <h3 className="min-w-0">
                        <button
                          type="button"
                          aria-expanded={isExpanded}
                          aria-controls={modelListId}
                          aria-label={`${group.displayName} models`}
                          aria-describedby={`${modelListId}-counts`}
                          onClick={() => setExpandedProviders((current) => ({
                            ...current,
                            [group.providerId]: !(current[group.providerId] ?? expandByDefault),
                          }))}
                          className="flex w-full min-w-0 items-center gap-2 rounded-md text-left hover:bg-white/5"
                        >
                          <ChevronRight aria-hidden="true" size={16}
                            className={`shrink-0 lc-dialog-muted transition-transform ${isExpanded ? "rotate-90" : ""}`} />
                          <span className="min-w-0">
                            <span className="block text-sm font-medium">
                              {group.displayName}
                            </span>
                            <span id={`${modelListId}-counts`} className="mt-0.5 block text-xs lc-dialog-muted">
                              {enabledCount} enabled · {group.discoveredCount} discovered
                            </span>
                          </span>
                        </button>
                      </h3>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={isProviderVisible}
                        aria-label={`${group.displayName} provider visibility`}
                        disabled={
                          !canToggleProviderVisibility ||
                          Boolean(visibilityUnavailableReason)
                        }
                        onClick={() =>
                          onSetProviderVisibleModels(
                            group.providerId,
                            isProviderVisible
                              ? []
                              : group.availableIds,
                          )
                        }
                        className="lc-model-visibility relative inline-flex h-5 w-8 shrink-0 items-center justify-self-end rounded-full border transition"
                      >
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
                            isProviderVisible
                              ? "translate-x-4"
                              : "translate-x-0.5"
                          }`}
                        />
                      </button>
                    </div>

                    {/* Models */}
                    <div id={modelListId} hidden={!isExpanded} className="divide-y divide-[var(--lc-color-border-subtle)] overflow-hidden lc-dialog-inset">
                      {isExpanded && filteredModels.length === 0 && (
                        <div className="px-4 py-5 text-sm lc-dialog-muted">
                          {group.isModelListLoaded
                            ? "No models available yet."
                            : "Models loading..."}
                        </div>
                      )}
                      {isExpanded && filteredModels.map((model) => {
                        const isAvailable = !model.savedOnly && isProviderModelAvailable(model);
                        const isVisible = visibleSet
                          ? visibleSet.has(model.id)
                          : isAvailable;
                        return (
                          <div
                            key={model.id}
                            className={`${VISIBILITY_ROW_CLASS} min-h-14 px-4 py-3 transition-colors ${
                              isAvailable
                                ? "hover:bg-white/5"
                                : "opacity-70"
                            }`}
                          >
                            <div className="min-w-0 text-left">
                              <p className="text-sm font-medium">
                                {formatModelDisplayName(model)}
                              </p>
                              {!isAvailable && (
                                <p className="mt-1 text-sm text-amber-300">
                                  {model.savedOnly
                                    ? group.isModelListLoaded ? "Missing from the current catalog" : "Model details unavailable"
                                    : getProviderModelUnavailableReason(model)}
                                </p>
                              )}
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={isVisible}
                              aria-label={`${formatModelDisplayName(model)} visibility`}
                              disabled={
                                (!isAvailable && !isVisible) ||
                                Boolean(visibilityUnavailableReason)
                              }
                              onClick={() => {
                                onToggleModelVisibility(
                                  group.providerId,
                                  model.id,
                                );
                              }}
                              className="lc-model-visibility relative inline-flex h-5 w-8 shrink-0 items-center justify-self-end rounded-full border transition disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition ${
                                  isVisible
                                    ? "translate-x-4"
                                    : "translate-x-0.5"
                                }`}
                              />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
