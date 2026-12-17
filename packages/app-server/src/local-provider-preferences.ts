import { LOCAL_USER_ID } from "./local-threads.js";
import {
  LocalProviderPreferenceScopeSchema,
  type LocalProviderPreferenceScope,
} from "./protocol.js";
import {
  BYOKPreferenceSchema,
  BYOKPreferencesUpdateRequestSchema,
  type BYOKPreference,
  type BYOKPreferencesUpdateRequest,
} from "@repo/shared-types";
import { ProviderIdSchema, type LocalWorkspaceGrant, type WorkspaceId } from "@repo/platform-protocol";
import type { LocalProviderService } from "./local-providers.js";
import { LOCAL_PROVIDER_MODEL_INVENTORY_MAX_MODELS } from "./local-provider-model-catalog.js";

type ModelVisibility = Record<string, string[]>;

export interface LocalProviderPreferencesOptions {
  getWorkspace(workspaceId?: WorkspaceId): Promise<LocalWorkspaceGrant | null>;
  store: {
    read(workspaceId: WorkspaceId): Promise<unknown | null>;
    write(workspaceId: WorkspaceId, preferences: unknown): Promise<void>;
    readProfileVisibility(): Promise<ModelVisibility>;
    writeProfileVisibility(visibleModelIds: ModelVisibility): Promise<void>;
  };
  providers: Pick<LocalProviderService, "listCatalog" | "getModel">;
}

/** Canonical profile visibility and workspace preferences; never credentials or runtime resolution. */
export class LocalProviderPreferences {
  private queue: Promise<void> = Promise.resolve();
  constructor(private readonly options: LocalProviderPreferencesOptions) {}
  read(
    runId: string | undefined,
    scope?: LocalProviderPreferenceScope,
  ): Promise<BYOKPreference> {
    return this.withGrant(runId, scope, async (grant) =>
      this.readCurrent(grant),
    );
  }
  update(
    runId: string | undefined,
    input: BYOKPreferencesUpdateRequest,
    scope?: LocalProviderPreferenceScope,
  ): Promise<BYOKPreference> {
    return this.withGrant(runId, scope, async (grant) => {
      const patch = BYOKPreferencesUpdateRequestSchema.parse(input);
      const current = await this.readCurrent(grant);
      const next = BYOKPreferenceSchema.parse({
        ...current,
        ...patch,
        updatedAt: new Date().toISOString(),
      });
      this.validateShape(next);
      await this.validateIntroducedModels(current, next);
      await this.assertCurrent(grant);
      await this.options.store.write(grant.workspaceId, next);
      return next;
    });
  }
  readModelVisibility(scope?: LocalProviderPreferenceScope): Promise<ModelVisibility> {
    return this.withVisibilityScope(scope, async (grant) => {
      const profile = await this.readProfileVisibility();
      if (!grant) return profile;
      const project = await this.readCurrent(grant, false);
      return { ...profile, ...project.visibleModelIds };
    });
  }
  setProviderVisibleModels(
    providerId: string,
    modelIds: string[],
    scope?: LocalProviderPreferenceScope,
  ): Promise<ModelVisibility> {
    return this.withVisibilityScope(scope, async (grant) => {
      const profile = await this.readProfileVisibility();
      const project = grant ? await this.readCurrent(grant, false) : null;
      const current = project?.visibleModelIds ?? profile;
      const visibleModelIds = { ...current, [providerId]: modelIds };
      this.validateVisibility(visibleModelIds);
      await this.validateIntroducedVisibility(providerId, current[providerId] ?? profile[providerId], modelIds);
      if (!grant || !project) {
        await this.options.store.writeProfileVisibility(visibleModelIds);
        return visibleModelIds;
      }
      await this.assertCurrent(grant);
      await this.options.store.write(grant.workspaceId, {
        ...project, visibleModelIds, updatedAt: new Date().toISOString(),
      });
      return { ...profile, ...visibleModelIds };
    });
  }
  private withVisibilityScope<T>(
    scope: LocalProviderPreferenceScope | undefined,
    operation: (grant: LocalWorkspaceGrant | null) => Promise<T>,
  ): Promise<T> {
    if (scope !== undefined) return this.withGrant(undefined, scope, operation);
    return this.track(this.queue.then(() => operation(null)));
  }
  private async readProfileVisibility(): Promise<ModelVisibility> {
    const visibility = await this.options.store.readProfileVisibility();
    this.validateVisibility(visibility);
    return visibility;
  }
  private withGrant<T>(
    runId: string | undefined,
    inputScope: LocalProviderPreferenceScope | undefined,
    operation: (grant: LocalWorkspaceGrant) => Promise<T>,
  ): Promise<T> {
    if (runId !== undefined)
      return Promise.reject(
        new Error(
          "Local provider preferences require the current granted workspace",
        ),
      );
    const expected = LocalProviderPreferenceScopeSchema.safeParse(inputScope);
    if (!expected.success)
      return Promise.reject(
        new Error(
          "Local provider preferences require an explicit workspace grant scope",
        ),
      );
    const captured = this.requireWorkspace(expected.data.workspaceId);
    return this.track(Promise.allSettled([this.queue, captured] as const).then(
      async ([, grant]) => {
        if (grant.status === "rejected") throw grant.reason;
        if (
          grant.value.workspaceId !== expected.data.workspaceId ||
          grant.value.grantedAt !== expected.data.grantedAt
        )
          throw new Error(
            "Workspace grant changed before provider preferences operation",
          );
        await this.assertCurrent(grant.value);
        const value = await operation(grant.value);
        await this.assertCurrent(grant.value);
        return value;
      },
    ));
  }
  private track<T>(result: Promise<T>): Promise<T> {
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private async readCurrent(
    grant: LocalWorkspaceGrant,
    initialize = true,
  ): Promise<BYOKPreference> {
    const stored = await this.options.store.read(grant.workspaceId);
    const preference = BYOKPreferenceSchema.parse(
      stored ?? {
        userId: LOCAL_USER_ID,
        workspaceId: grant.workspaceId,
        visibleModelIds: {},
        updatedAt: new Date().toISOString(),
      },
    );
    if (
      preference.workspaceId !== grant.workspaceId ||
      preference.userId !== LOCAL_USER_ID ||
      preference.defaultCredentialId !== undefined
    )
      throw new Error("Stored provider preferences identity is invalid");
    this.validateShape(preference);
    await this.assertCurrent(grant);
    if (stored === null && initialize)
      await this.options.store.write(grant.workspaceId, preference);
    return preference;
  }
  private validateShape(preference: BYOKPreference): void {
    const providers = new Set(
      this.options.providers.listCatalog().map((entry) => entry.providerId),
    );
    this.validateVisibility(preference.visibleModelIds, providers);
    if (
      preference.defaultProviderId &&
      !providers.has(preference.defaultProviderId)
    )
      throw new Error("Default provider is unavailable");
    if (preference.defaultModelId && !preference.defaultProviderId)
      throw new Error("Default provider model is unavailable");
  }
  private validateVisibility(visibility: ModelVisibility, providers = new Set(
    this.options.providers.listCatalog().map((entry) => entry.providerId),
  )): void {
    if (Object.keys(visibility).length > 64)
      throw new Error("Too many provider visibility records");
    for (const [providerId, models] of Object.entries(visibility)) {
      if (!providers.has(providerId) || models.length > LOCAL_PROVIDER_MODEL_INVENTORY_MAX_MODELS ||
          new Set(models).size !== models.length)
        throw new Error("Provider model visibility is invalid");
    }
  }
  private async validateIntroducedModels(
    current: BYOKPreference,
    next: BYOKPreference,
  ): Promise<void> {
    for (const [providerId, models] of Object.entries(next.visibleModelIds)) {
      await this.validateIntroducedVisibility(providerId, current.visibleModelIds[providerId], models);
    }
    if (next.defaultModelId && (
      next.defaultProviderId !== current.defaultProviderId ||
      next.defaultModelId !== current.defaultModelId
    )) {
      if (!next.defaultProviderId || !await this.options.providers.getModel(
        ProviderIdSchema.parse(next.defaultProviderId), next.defaultModelId,
      )) throw new Error("Default provider model is unavailable");
    }
  }
  private async validateIntroducedVisibility(
    providerId: string, savedIds: string[] | undefined, modelIds: string[],
  ): Promise<void> {
    // Saved references remain readable and removable if a provider disconnects.
    const saved = new Set(savedIds);
    const introduced = modelIds.filter((model) => !saved.has(model));
    if (introduced.length === 0) return;
    const id = ProviderIdSchema.parse(providerId);
    const declared = await Promise.all(introduced.map((model) => this.options.providers.getModel(id, model)));
    if (declared.some((model) => model === null))
      throw new Error("Provider model visibility names an unavailable model");
  }
  private async requireWorkspace(workspaceId?: WorkspaceId): Promise<LocalWorkspaceGrant> {
    const grant = await this.options.getWorkspace(workspaceId);
    if (!grant || grant.readiness !== "ready" || (workspaceId !== undefined && grant.workspaceId !== workspaceId))
      throw new Error(
        "A ready local workspace is required for provider preferences",
      );
    return grant;
  }
  private async assertCurrent(expected: LocalWorkspaceGrant): Promise<void> {
    const current = await this.requireWorkspace(expected.workspaceId);
    if (
      current.workspaceId !== expected.workspaceId ||
      current.grantedAt !== expected.grantedAt
    )
      throw new Error(
        "Workspace grant changed during provider preferences operation",
      );
  }
}
