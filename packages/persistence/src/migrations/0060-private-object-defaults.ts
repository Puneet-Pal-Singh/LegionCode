import type { SqlMigration } from "./types.js";

// Defaults belong to the object creator. Only undo per-schema grants for
// this migrator, never change global privileges or other owners' defaults.
export const privateObjectDefaultsMigration: SqlMigration = {
  id: "0060_private_object_defaults",
  description: "Stop automatic Data API grants on new public tables and sequences",
  statements: [
    `DO $defaults$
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
        WHERE d.defaclrole = current_user::regrole
          AND d.defaclnamespace IN (0, 'public'::regnamespace)
          AND d.defaclobjtype IN ('r', 'S')
          AND (a.grantee = 0 OR a.grantee IN (
            SELECT oid FROM pg_roles WHERE rolname IN ('anon', 'authenticated', 'service_role')
          ))
      ) THEN
        RAISE EXCEPTION 'Review remaining default Data API grants for the migration role';
      END IF;
    END
    $defaults$`,
  ],
};
