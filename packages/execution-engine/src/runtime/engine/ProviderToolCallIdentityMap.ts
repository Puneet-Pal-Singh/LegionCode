/**
 * Keeps protocol-safe tool-call ids internal while preserving the exact id
 * required by the provider transcript.
 */
export class ProviderToolCallIdentityMap {
  private readonly providerIdsByProtocolId = new Map<string, string>();
  private readonly ambiguousProtocolIds = new Set<string>();

  register(protocolToolCallId: string, providerToolCallId: string): void {
    const previous = this.providerIdsByProtocolId.get(protocolToolCallId);
    if (previous !== undefined && previous !== providerToolCallId) {
      this.ambiguousProtocolIds.add(protocolToolCallId);
    }
    this.providerIdsByProtocolId.set(protocolToolCallId, providerToolCallId);
  }

  toProviderId(protocolToolCallId: string): string {
    return (
      this.providerIdsByProtocolId.get(protocolToolCallId) ??
      protocolToolCallId
    );
  }

  readRegisteredProviderId(protocolToolCallId: string): string | undefined {
    if (this.ambiguousProtocolIds.has(protocolToolCallId)) return undefined;
    return this.providerIdsByProtocolId.get(protocolToolCallId);
  }

  readRegisteredProtocolId(providerToolCallId: string): string | undefined {
    let match: string | undefined;
    for (const [protocolId, providerId] of this.providerIdsByProtocolId) {
      if (providerId !== providerToolCallId) continue;
      if (match || this.ambiguousProtocolIds.has(protocolId)) return undefined;
      match = protocolId;
    }
    return match;
  }
}
