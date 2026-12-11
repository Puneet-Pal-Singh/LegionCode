/** Eligibility shared by saved-account discovery and locked account selection. */
export const DIRECT_API_KEY_CONNECTION_PREDICATE = `
  credential_kind = 'api_key'
  AND status = 'connected' AND deleted_at IS NULL AND refresh_claim_id IS NULL
  AND connection_config_json IS NULL AND auth_owner_generation > 0 AND token_material_version > 0
`;

export const OPEN_CODE_GO_API_KEY_PREDICATE = `
  provider_id = 'opencode-go' AND credential_kind = 'api_key'
  AND status = 'connected' AND deleted_at IS NULL AND refresh_claim_id IS NULL
  AND auth_owner_generation > 0 AND token_material_version > 0
  AND (connection_config_json IS NULL OR connection_config_json = '{"providerId":"opencode-go"}'::jsonb)
`;
