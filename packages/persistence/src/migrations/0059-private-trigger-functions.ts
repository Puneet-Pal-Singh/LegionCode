import type { SqlMigration } from "./types.js";

// Preserve the trigger bindings from 0033 while removing reliance on the
// caller's search path. Both functions still run with the caller's privileges.
export const privateTriggerFunctionsMigration: SqlMigration = {
  id: "0059_private_trigger_functions",
  description: "Pin trigger name resolution and restrict function execution",
  statements: [
    `CREATE OR REPLACE FUNCTION public.bump_thread_input_revision_from_lifecycle()
      RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
      SET search_path = pg_catalog, pg_temp AS $$
      DECLARE admission_session UUID;
      BEGIN
        IF NEW.event_type NOT IN ('turn.started','turn.completed','turn.failed','turn.interrupted') THEN
          RETURN NEW;
        END IF;
        SELECT session_id INTO admission_session
        FROM public.canonical_turn_admissions WHERE turn_id = NEW.turn_id;
        IF admission_session IS NOT NULL THEN
          UPDATE public.thread_input_state
          SET revision = revision + 1, updated_at = now()
          WHERE session_id = admission_session AND thread_id = NEW.thread_id;
        END IF;
        RETURN NEW;
      END;
      $$`,
    `CREATE OR REPLACE FUNCTION public.bump_thread_input_revision_from_admission()
      RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
      SET search_path = pg_catalog, pg_temp AS $$
      BEGIN
        UPDATE public.thread_input_state
        SET revision = revision + 1, updated_at = now()
        WHERE session_id = NEW.session_id AND thread_id = NEW.thread_id;
        RETURN NEW;
      END;
      $$`,
    `DO $triggers$
    DECLARE
      fn regprocedure;
      grantees text;
    BEGIN
      SELECT concat_ws(', ', 'PUBLIC', string_agg(quote_ident(rolname), ', '))
      INTO grantees FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role');

      FOREACH fn IN ARRAY ARRAY[
        'public.reject_workspace_snapshot_mutation()'::regprocedure,
        'public.enforce_task_checkout_transition()'::regprocedure,
        'public.prevent_thread_id_rebinding()'::regprocedure,
        'public.bump_thread_input_revision_from_lifecycle()'::regprocedure,
        'public.bump_thread_input_revision_from_admission()'::regprocedure
      ]
      LOOP
        EXECUTE format('ALTER FUNCTION %s SET search_path = pg_catalog, pg_temp', fn);
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %s', fn, grantees);
        IF EXISTS (
          SELECT FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
          AND has_function_privilege(oid, fn, 'EXECUTE')
        ) THEN
          RAISE EXCEPTION 'Data API execution privilege remains on %', fn;
        END IF;
      END LOOP;
    END
    $triggers$`,
  ],
};
