/** Eligibility shared by saved-account discovery and locked account selection. */
export const DIRECT_API_KEY_CONNECTION_PREDICATE = `
  credential_kind = 'api_key'
  AND status = 'connected' AND deleted_at IS NULL AND refresh_claim_id IS NULL
  AND connection_config_json IS NULL AND auth_owner_generation > 0 AND token_material_version > 0
`;

const openCodeKey = (provider: "opencode-go" | "opencode-zen") => `
  provider_id = '${provider}' AND credential_kind = 'api_key'
  AND status = 'connected' AND deleted_at IS NULL AND refresh_claim_id IS NULL
  AND auth_owner_generation > 0 AND token_material_version > 0
  AND (connection_config_json IS NULL OR connection_config_json = '{"providerId":"${provider}"}'::jsonb)
`;

export const OPEN_CODE_GO_API_KEY_PREDICATE = openCodeKey("opencode-go");
export const OPEN_CODE_ZEN_API_KEY_PREDICATE = openCodeKey("opencode-zen");
