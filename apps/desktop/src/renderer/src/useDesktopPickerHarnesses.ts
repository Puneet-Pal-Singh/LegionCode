import { harnessCatalog, type ModelPickerHarness } from "@legioncode/client-ui";
import type { AppServerClient } from "@legioncode/sdk";
import type { HarnessStatusRequest } from "@repo/platform-protocol";
import { useEffect, useMemo, useState } from "react";
import type { InstalledDesktopHarness } from "../../shared/desktop-api";

const emptyHarnesses: readonly ModelPickerHarness[] = [];

/** Installed CLI names are local to this computer. Saved connections are scoped to one grant. */
export function useDesktopPickerHarnesses(
  scope: (HarnessStatusRequest & { client: AppServerClient; grantedAt: string }) | null,
  active: boolean,
  revision: number,
): readonly ModelPickerHarness[] {
  const request = useMemo(() => active ? { scope, revision } : null, [active, revision, scope]);
  const [read, setRead] = useState<{
    request: NonNullable<typeof request>;
    items: readonly ModelPickerHarness[];
  } | null>(null);

  useEffect(() => {
    if (!request) return;
    let current = true;
    const owner = request.scope;
    const loadSaved = async () => {
      if (!owner) return [];
      const { workspaceId, environmentId } = owner;
      const { instances } = await owner.client.getHarnessStatus({ workspaceId, environmentId });
      if (instances.some((item) => item.workspaceId !== workspaceId || item.environmentId !== environmentId)) {
        throw new Error("Harness status belongs to a different workspace.");
      }
      return instances.filter((item) => item.connectionId !== null).map((item) => item.harness);
    };
    void Promise.allSettled([
      window.desktop.listInstalledHarnesses(),
      loadSaved(),
    ]).then(([installed, saved]) => {
      if (!current) return;
      const installedKinds = new Set(installed.status === "fulfilled" ? installed.value : []);
      const savedKinds = new Set<InstalledDesktopHarness>(saved.status === "fulfilled" ? saved.value : []);
      const items = harnessCatalog.flatMap(({ kind, label, icon }): ModelPickerHarness[] => {
        const configured = savedKinds.has(kind);
        if (!configured && !installedKinds.has(kind)) return [];
        return [{
          id: kind,
          label,
          icon,
          unavailableReason: configured
            ? "Connection saved. This harness is unavailable for local execution in this build."
            : "CLI installed. Open Provider connections to check account and runtime setup.",
        }];
      });
      setRead({ request, items });
    });
    return () => { current = false; };
  }, [request]);

  return read?.request === request ? read.items : emptyHarnesses;
}
