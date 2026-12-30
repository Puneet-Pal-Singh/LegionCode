import { localSkillLimits } from "@repo/platform-protocol/skills";
import type Database from "better-sqlite3";
import type { LocalWorkspaceGrant } from "@repo/platform-protocol";
import { z } from "zod";

type Scope = Pick<LocalWorkspaceGrant, "workspaceId" | "grantedAt">;
type Change = { install: string; content: string } | { remove: string };
const records = z.array(z.object({
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64),
  content: z.string().min(1).max(131072),
})).max(localSkillLimits.installed);

// Local data, never conversation events. Keep the grant in the key so a
// reopened path cannot inherit a previous project's installed instructions.
export function localSkillPackages(
  database: Database.Database,
  guard: <T>(operation: () => T) => T,
) {
  return (scope: Scope, change?: Change) => guard(() => {
    const key = "skill_packages_v1:" + JSON.stringify([scope.workspaceId, scope.grantedAt]);
    const read = () => {
      const row = database.prepare("SELECT value FROM metadata WHERE key = ?").get(key) as
        { value: string } | undefined;
      return records.parse(row ? JSON.parse(row.value) : []);
    };
    if (!change) return read();
    return database.transaction(() => {
      const current = read();
      if ("install" in change) {
        if (current.some(item => item.id === change.install)) throw new Error("Already installed");
        current.push({ id: change.install, content: change.content });
      } else {
        const index = current.findIndex(item => item.id === change.remove);
        if (index < 0) throw new Error("Package unavailable");
        current.splice(index, 1);
      }
      const value = JSON.stringify(records.parse(current));
      if (Buffer.byteLength(value) > localSkillLimits.storageBytes) throw new Error("Package storage full");
      database.prepare("INSERT INTO metadata(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
        .run(key, value);
      return current;
    }).immediate();
  });
}
