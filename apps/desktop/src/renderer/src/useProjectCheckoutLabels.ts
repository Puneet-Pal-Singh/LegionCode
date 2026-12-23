import type { ThreadSidebarWorkspaceGroup } from "@legioncode/sdk";
import { WorkspaceIdSchema } from "@repo/platform-protocol";
import { useEffect, useState } from "react";

/** Resolve only colliding folder names. Keep path hints in this renderer,
 * outside the persisted sidebar layout, thread model and cloud metadata. */
export function useProjectCheckoutLabels(
  projects: readonly ThreadSidebarWorkspaceGroup[],
  repositories: ReadonlyMap<string, string>,
) {
  const names = new Map<string, ThreadSidebarWorkspaceGroup[]>();
  for (const project of projects) {
    const name = project.label?.toLowerCase();
    if (!name) continue;
    const same = names.get(name);
    if (same) same.push(project);
    else names.set(name, [project]);
  }
  const collisions = [...names.values()].filter(group => group.length > 1);
  // Workspace IDs exclude '|'. Sort so a new chat or reordering projects
  // doesn't cause another round of IPC.
  const key = collisions.flat().flatMap(project => project.workspaceId ?? []).sort().join("|");
  const [parents, setParents] = useState(new Map<string, string>());
  useEffect(() => {
    let active = true;
    async function readParents() {
      const resolved = new Map<string, string>();
      await Promise.all(key.split("|").filter(Boolean).map(async id => {
        try {
          const path = await window.desktop.projectDisplayPath(WorkspaceIdSchema.parse(id));
          const parent = path.split(/[\\/]/u).at(-2);
          if (parent) resolved.set(id, parent);
        } catch {
          // A revoked or unlinked folder has no display path. Keep its
          // short workspace identifier so old chats remain distinguishable.
        }
      }));
      if (active) setParents(resolved);
    }
    void readParents();
    return () => { active = false; };
  }, [key]);

  const labels = new Map<string, { repository: string; location: string }>();
  for (const group of collisions) {
    const candidates = group.map(project => {
      const id = project.workspaceSelectionId;
      const repository = repositories.get(id);
      const owner = repository?.split("/")[0];
      const location = project.placement === "hosted" ? "Cloud" : parents.get(id);
      return { id, repository: repository ?? project.label!, owner, location };
    });
    for (const { id, repository, owner, location } of candidates) {
      const uniqueOwner = owner && !candidates.some(other =>
        other.id !== id && other.owner?.toLowerCase() === owner.toLowerCase());
      const uniqueLocation = location && !candidates.some(other => other.id !== id && other.location === location);
      const hint = uniqueOwner ? owner : uniqueLocation ? location : "…" + id.slice(-6);
      labels.set(id, { repository, location: hint });
    }
  }
  return labels;
}
