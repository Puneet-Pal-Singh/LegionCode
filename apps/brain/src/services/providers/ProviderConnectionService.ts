/**
 * ProviderConnectionService
 * Single Responsibility: Query provider connection status
 */

import type { ProviderConnection, ProviderId } from "@repo/shared-types";
import { providerAdmissionId } from "@repo/persistence";
import type { ProviderCredentialService } from "./ProviderCredentialService";
import { ProviderRegistryService } from "./ProviderRegistryService";

/**
 * ProviderConnectionService - Queries connection status for all providers
 */
export class ProviderConnectionService {
  private credentialService: ProviderCredentialService; // Injected credential service
  private readonly registryService: ProviderRegistryService;

  constructor(
    credentialService: ProviderCredentialService,
    registryService: ProviderRegistryService,
  ) {
    this.credentialService = credentialService;
    this.registryService = registryService;
  }

  /**
   * Get connection status for all providers
   */
  async getStatus(): Promise<ProviderConnection[]> {
    return this.resolveConnections({ includeCapabilities: false });
  }

  async getConnections(): Promise<ProviderConnection[]> {
    return this.resolveConnections({ includeCapabilities: true });
  }

  // A writer discovery request concerns one provider. It must not enumerate
  // other workspace accounts or return their configuration to the runtime.
  async admissionFor(providerId: ProviderId): Promise<string | undefined> {
    const connection = await this.resolveProviderConnection(providerId, { includeCapabilities: true });
    return connection.status === "connected" ? connection.admissionId : undefined;
  }

  private async resolveConnections(input: {
    includeCapabilities: boolean;
  }): Promise<ProviderConnection[]> {
    const connections: ProviderConnection[] = [];
    for (const providerId of this.registryService.listProviderIds()) {
      connections.push(
        await this.resolveProviderConnection(
          providerId,
          input.includeCapabilities,
        ),
      );
    }
    return connections;
  }

  private async resolveProviderConnection(
    providerId: ProviderId,
    includeCapabilities: boolean,
  ): Promise<ProviderConnection> {
    const capabilities = includeCapabilities
      ? this.registryService.getProviderCapabilities(providerId)
      : undefined;
    try {
      const credential =
        await this.credentialService.resolveCredential(providerId);
      const isConnected = credential !== null;
      const config = credential?.connectionConfig;
      const admissionId = includeCapabilities && credential?.credentialId &&
        credential.ownerGeneration !== undefined && credential.tokenMaterialVersion !== undefined
        ? await providerAdmissionId(credential.credentialId, credential.ownerGeneration, credential.tokenMaterialVersion)
        : undefined;
      return {
        providerId,
        ...(admissionId ? { admissionId } : {}),
        status: isConnected ? "connected" : "disconnected",
        lastValidatedAt: isConnected ? new Date().toISOString() : undefined,
        capabilities,
        config,
      };
    } catch (error) {
      console.warn(
        `[provider/connections] failed to read connection status for ${providerId}`,
        error,
      );
      return {
        providerId,
        status: "failed",
        errorCode: "PROVIDER_UNAVAILABLE",
        errorMessage:
          "Credential store is temporarily unavailable for this provider.",
        capabilities,
      };
    }
  }
}
