import type { SqlMigration } from "./types.js";

/** Move complete combined connections to their explicit provider identity. */
export const cloudflareProviderIdentitiesMigration: SqlMigration = {
  id: "0035_cloudflare_provider_identities",
  description: "Migrate configured Cloudflare connections to explicit provider identities",
  statements: [
    `WITH candidates AS (
      SELECT id, user_id, connection_config_json,
        CASE connection_config_json->>'routeMode'
          WHEN 'workers-ai-direct' THEN 'cloudflare-workers-ai'
          WHEN 'ai-gateway' THEN 'cloudflare-ai-gateway'
        END AS target_provider_id
      FROM provider_credentials
      WHERE provider_id = 'cloudflare-ai' AND deleted_at IS NULL
        AND connection_config_json->>'providerId' = 'cloudflare-ai'
        AND connection_config_json->>'accountId' ~ '^[A-Za-z0-9_-]{1,128}$'
        AND (connection_config_json->>'routeMode' = 'workers-ai-direct'
          OR (connection_config_json->>'routeMode' = 'ai-gateway'
            AND connection_config_json->>'gatewayId' ~ '^[A-Za-z0-9_-]{1,128}$'))
    ), migrated AS (
      UPDATE provider_credentials AS credential
      SET provider_id = candidate.target_provider_id,
        connection_config_json =
          (candidate.connection_config_json - 'routeMode') ||
          jsonb_build_object('providerId', candidate.target_provider_id),
        updated_at = now()
      FROM candidates AS candidate
      WHERE credential.id = candidate.id
        AND NOT EXISTS (
          SELECT 1 FROM provider_credentials AS existing
          WHERE existing.user_id = candidate.user_id
            AND existing.provider_id = candidate.target_provider_id
            AND existing.deleted_at IS NULL
        )
      RETURNING credential.user_id, credential.provider_id
    )
    UPDATE provider_preferences AS preference
    SET default_provider_id = CASE
        WHEN preference.default_provider_id = 'cloudflare-ai' THEN migrated.provider_id
        ELSE preference.default_provider_id END,
      visible_model_ids_json = CASE
        WHEN preference.visible_model_ids_json ? 'cloudflare-ai' THEN
          jsonb_build_object(migrated.provider_id, preference.visible_model_ids_json->'cloudflare-ai') ||
          (preference.visible_model_ids_json - 'cloudflare-ai')
        ELSE preference.visible_model_ids_json END,
      updated_at = now()
    FROM migrated WHERE preference.user_id = migrated.user_id`,
  ],
};
