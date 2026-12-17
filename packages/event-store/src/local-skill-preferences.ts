import type Database from "better-sqlite3";
import type { LocalWorkspaceGrant } from "@repo/platform-protocol";
import { z } from "zod";

type Scope = Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt">;
const names = z.array(z.string().min(1).max(64)).max(1024);

// Store only disabled names. Regranting a path starts a fresh preference scope.
export function localSkillPreferences(
  database: Database.Database,
  guard: <T>(operation: () => T) => T,
) {
  return (scope: Scope, update?: { name: string; enabled: boolean }) => guard(() => {
    const key = "skills_disabled_v1:" + JSON.stringify([scope.workspaceId, scope.grantedAt]);
    const read = () => {
      const row = database.prepare("SELECT value FROM metadata WHERE key = ?").get(key) as
        { value: string } | undefined;
      return new Set(row ? names.parse(JSON.parse(row.value)) : []);
    };
    if (!update) return read();
    return database.transaction(() => {
      const disabled = read();
      if (update.enabled) disabled.delete(update.name);
      else disabled.add(update.name);
      database.prepare("INSERT INTO metadata(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
        .run(key, JSON.stringify(names.parse([...disabled])));
      return disabled;
    }).immediate();
  });
}
