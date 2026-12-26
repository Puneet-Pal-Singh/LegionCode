import type { SqlMigration } from "./types.js";

// Snapshot at 0057, including the runner's ledger. Do not sweep other tenants,
// extension objects or unrelated tables that also happen to be in public.
const privateTables = [
  "account_artifact_cleanup",
  "accounts",
  "artifact_changed_files",
  "artifact_events",
  "artifact_metadata",
  "artifact_metadata_changed_files",
  "artifacts",
  "auth_sessions",
  "canonical_approval_projections",
  "canonical_event_scope_sequences",
  "canonical_events",
  "canonical_lifecycle_events",
  "canonical_lifecycle_projections",
  "canonical_run_item_projections",
  "canonical_run_projections",
  "canonical_thread_item_projections",
  "canonical_thread_projections",
  "canonical_tool_call_projections",
  "canonical_turn_admissions",
  "cloud_invitations",
  "context_snapshot_sources",
  "context_snapshots",
  "harness_bindings",
  "harness_configured_instances",
  "harness_control_command_receipts",
  "harness_next_selections",
  "harness_observation_receipts",
  "harness_process_generations",
  "harness_reply_claims",
  "hook_definitions",
  "hosted_reviewed_publications",
  "legacy_history_import_receipts",
  "memory_events",
  "message_parts",
  "messages",
  "oauth_tokens",
  "permission_decisions",
  "permission_requests",
  "provider_audit_events",
  "provider_axis_quota",
  "provider_credential_default_epochs",
  "provider_credentials",
  "provider_preferences",
  "provider_registry_cache",
  "provider_user_model_cache",
  "repos",
  "reviewed_handoffs",
  "run_events",
  "run_steps",
  "runs",
  "runtime_event_inbox",
  "schema_migrations",
  "sessions",
  "sidebar_preferences",
  "task_checkouts",
  "tasks",
  "thread_input_state",
  "thread_inputs",
  "thread_read_receipts",
  "users",
  "workspace_manifests",
  "workspace_selections",
  "workspace_snapshots",
  "workspaces",
] as const;

// The owner continues to run migrations. A separate Brain login requires
// explicit server policies. A Supabase JWT is not a LegionCode session.
export const privatePostgresTablesMigration: SqlMigration = {
  id: "0058_private_postgres_tables",
  description: "Restrict application persistence to trusted Postgres connections",
  statements: [
    `DO $private$
    DECLARE
      relation_name text;
      target regclass;
      api_role name;
      grantees text := 'PUBLIC';
    BEGIN
      IF current_schema IS DISTINCT FROM 'public' THEN
        RAISE EXCEPTION 'Expected LegionCode persistence in the public schema';
      END IF;

      -- Plain Postgres and local PGlite need not have Supabase roles.
      FOR api_role IN SELECT rolname FROM pg_roles
        WHERE rolname IN ('anon', 'authenticated', 'service_role')
      LOOP
        grantees := grantees || format(', %I', api_role);
      END LOOP;

      FOREACH relation_name IN ARRAY ARRAY['${privateTables.join("', '")}']
      LOOP
        -- Only PostgresMigrationLedger creates the ledger. Consumers that
        -- apply the statements directly still require every application table.
        IF relation_name = 'schema_migrations' AND to_regclass('public.schema_migrations') IS NULL THEN
          CONTINUE;
        END IF;
        target := format('public.%I', relation_name)::regclass;
        EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
        EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %s FROM %s', target, grantees);
        -- Direct revocation alone cannot remove inherited privileges.
        IF EXISTS (
          SELECT FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
          AND (has_table_privilege(oid, target, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
            OR has_any_column_privilege(oid, target, 'SELECT, INSERT, UPDATE, REFERENCES'))
        ) THEN
          RAISE EXCEPTION 'Data API privileges remain on %', target;
        END IF;
      END LOOP;

      FOREACH target IN ARRAY ARRAY[
        pg_get_serial_sequence('public.canonical_events', 'global_sequence')::regclass,
        pg_get_serial_sequence('public.canonical_lifecycle_events', 'append_order')::regclass
      ]
      LOOP
        IF target IS NULL THEN
          RAISE EXCEPTION 'Missing LegionCode event sequence';
        END IF;
        EXECUTE format('REVOKE ALL PRIVILEGES ON SEQUENCE %s FROM %s', target, grantees);
        IF EXISTS (
          SELECT FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
          AND has_sequence_privilege(oid, target, 'USAGE, SELECT, UPDATE')
        ) THEN
          RAISE EXCEPTION 'Data API privileges remain on %', target;
        END IF;
      END LOOP;
    END
    $private$`,
  ],
};
