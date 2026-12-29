import type Database from "better-sqlite3";
import type { LocalWorkspaceGrant } from "@repo/platform-protocol";
import { z } from "zod";

type Scope = Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt">;
const names = z.array(z.string().min(1).max(129)).max(1024);

// Store only disabled names. Regranting a path starts a fresh preference scope.
export function localSkillPreferences(
  database: Database.Database,
  guard: <T>(operation: () => T) => T,
) {
  return (scope: Scope, update?: { name: string; enabled: boolean }, installed: string[] = []) => guard(() => {
    const suffix = JSON.stringify([scope.workspaceId, scope.grantedAt]);
    const key = "skills_disabled_v2:" + suffix;
    const lookup = (key: string) => database.prepare("SELECT value FROM metadata WHERE key = ?").get(key) as
      { value: string } | undefined;
    const read = () => {
      const current = lookup(key);
      if (current) return new Set(names.parse(JSON.parse(current.value)));
      // Preserve legacy disables on every matching source until an explicit
      // change saves the independent choices in the new format.
      const old = lookup("skills_disabled_v1:" + suffix);
      const disabled = new Set(old ? names.parse(JSON.parse(old.value)) : []);
      for (const name of installed) {
        const short = name.split(":")[1];
        if (short && disabled.has(short)) disabled.add(name);
      }
      return disabled;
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
