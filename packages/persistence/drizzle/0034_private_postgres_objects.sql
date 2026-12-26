-- Drizzle journal through 0032. Mirrors worker migrations 0058–0060 for its 43 tables and one trigger.
DO $private$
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

  FOREACH relation_name IN ARRAY ARRAY[
    'accounts',
    'artifact_changed_files',
    'artifact_events',
    'artifact_metadata',
    'artifact_metadata_changed_files',
    'artifacts',
    'auth_sessions',
    'canonical_approval_projections',
    'canonical_event_scope_sequences',
    'canonical_events',
    'canonical_lifecycle_events',
    'canonical_lifecycle_projections',
    'canonical_run_item_projections',
    'canonical_run_projections',
    'canonical_thread_item_projections',
    'canonical_thread_projections',
    'canonical_tool_call_projections',
    'canonical_turn_admissions',
    'context_snapshot_sources',
    'context_snapshots',
    'memory_events',
    'message_parts',
    'messages',
    'oauth_tokens',
    'permission_decisions',
    'permission_requests',
    'provider_audit_events',
    'provider_axis_quota',
    'provider_credentials',
    'provider_preferences',
    'provider_registry_cache',
    'provider_user_model_cache',
    'repos',
    'run_events',
    'run_steps',
    'runs',
    'runtime_event_inbox',
    'sessions',
    'tasks',
    'users',
    'workspace_manifests',
    'workspace_selections',
    'workspaces'
  ]
  LOOP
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
$private$;
--> statement-breakpoint
DO $triggers$
DECLARE
  fn regprocedure;
  grantees text;
BEGIN
  SELECT concat_ws(', ', 'PUBLIC', string_agg(quote_ident(rolname), ', '))
  INTO grantees FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role');

  fn := 'public.prevent_thread_id_rebinding()'::regprocedure;
  EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, pg_temp', fn);
  EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %s', fn, grantees);
  IF EXISTS (
    SELECT FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
    AND has_function_privilege(oid, fn, 'EXECUTE')
  ) THEN
    RAISE EXCEPTION 'Data API execution privilege remains on %', fn;
  END IF;
END
$triggers$;
--> statement-breakpoint
DO $defaults$
DECLARE
  grantees text;
BEGIN
  SELECT concat_ws(', ', 'PUBLIC', string_agg(quote_ident(rolname), ', '))
  INTO grantees FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role');

  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM %s', grantees);
  EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %s', grantees);

  -- A schema-level revoke cannot cancel a global default grant.
  IF EXISTS (
    SELECT FROM pg_default_acl d
    CROSS JOIN LATERAL aclexplode(d.defaclacl) a
    WHERE d.defaclrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND d.defaclnamespace IN (0, 'public'::regnamespace)
      AND d.defaclobjtype IN ('r', 'S')
      AND (a.grantee = 0 OR EXISTS (
        SELECT FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
          AND pg_has_role(oid, NULLIF(a.grantee, 0), 'USAGE')
      ))
  ) THEN
    RAISE EXCEPTION 'Review remaining default Data API grants for the migration role';
  END IF;
END
$defaults$;
