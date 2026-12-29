import type { HostedWorkspaceConfiguration } from "@legioncode/sdk";
import type { CloudEnvironmentChange } from "@repo/platform-protocol";
import type { EnvironmentProject } from "./CloudEnvironments.js";
import { verifyWebRecipe } from "./automaticSetup.js";
import { resolveSetupTarget } from "./cloudEnvironmentSetup.js";

// Every step consumes the revision returned by the previous one. A concurrent
// edit must stop publication, even when the environment name still matches.
export async function publishEnvironment(
  project: EnvironmentProject, config: HostedWorkspaceConfiguration,
  change: Extract<CloudEnvironmentChange, { action: "save" }>, dirty: boolean,
  progress: (step: "save" | "build" | "publish", config: HostedWorkspaceConfiguration, id: string) => void,
  expectedRevisions?: readonly string[],
) {
  const { client, workspaceId } = project;
  if (expectedRevisions?.[0]) change = { ...change, draft: await verifyWebRecipe(client, change.draft, expectedRevisions[0]) };
  const before = config.catalog!;
  let current = config;
  let id = change.id;
  if (dirty || !id) {
    current = await client.updateHostedWorkspaceConfiguration({
      workspaceId, expectedVersion: config.version, patch: { environmentChange: expectedRevisions
        ? { ...change, draft: { ...change.draft, startInstructions: "" } } : change },
    });
    id ??= current.catalog?.environments.find(item => !before.environments.some(old => old.id === item.id))?.id;
  }
  const saved = current.catalog?.environments.find(item => item.id === id);
  if (!id || !saved || current.workspaceId !== workspaceId) throw new Error("Missing saved environment");
  progress("save", current, id);
  const target = await resolveSetupTarget(client, current, workspaceId, saved.draft.repositories[0]!);
  const update = (action: "build" | "publish", base: HostedWorkspaceConfiguration) =>
    client.updateHostedWorkspaceConfiguration({
      workspaceId: target.workspaceId, expectedVersion: base.version,
      patch: { environmentChange: { action, id: saved.id, revision: base.catalog!.revision,
        ...(action === "build" && expectedRevisions && { expectedRevisions: [...expectedRevisions],
          verifiedStartInstructions: change.draft.startInstructions }) } },
    });
  progress("build", current, id);
  const built = await update("build", target.config);
  const prepared = built.catalog?.environments.find(item => item.id === id)?.prepared;
  if (!prepared || built.workspaceId !== target.workspaceId) throw new Error("Missing verified checkout");
  if (expectedRevisions && (prepared.startInstructions !== change.draft.startInstructions ||
      prepared.repositories.length !== expectedRevisions.length ||
      prepared.repositories.some((repo, i) => repo.commit !== expectedRevisions[i]))) {
    throw new Error("Setup revisions changed");
  }
  progress("publish", { ...current, catalog: built.catalog }, id);
  // A lost response can follow a committed publication. Confirm by snapshot
  // identity before reporting success, without replaying any installer.
  const published = await update("publish", built).catch(async reason => {
    const check = await client.readHostedWorkspaceConfiguration({ workspaceId, includeEnvironments: true }).catch(() => undefined);
    if (check?.catalog?.environments.find(item => item.id === id)?.snapshot?.id !== prepared.id) throw reason;
    return check;
  });
  const item = published.catalog?.environments.find(entry => entry.id === id);
  if (!item?.published || item.snapshot?.id !== prepared.id) throw new Error("Publication unconfirmed");
  return { item, config: { ...current, catalog: published.catalog } };
}
