import type { AppServerClient } from "@legioncode/sdk";
import type { LocalWorkspaceGrant, WorkspaceId } from "@repo/platform-protocol";
import type { WorkspaceSelection } from "../../shared/desktop-api";

export type DesktopWorkspaceAccessSource =
  | { kind: "folder"; selection: WorkspaceSelection }
  | { kind: "retained"; workspaceId: WorkspaceId };

type WorkspaceAccessResult =
  | { status: "selected"; grant: LocalWorkspaceGrant }
  | { status: "grant-required" }
  | { status: "superseded" };

/** Navigation metadata never grants access; only the App Server selects a retained grant. */
export async function acquireDesktopWorkspaceAccess(
  client: Pick<AppServerClient, "grantWorkspace" | "listWorkspaceGrants" | "selectWorkspaceGrant">,
  source: DesktopWorkspaceAccessSource,
  isCurrent: () => boolean,
): Promise<WorkspaceAccessResult> {
  if (!isCurrent()) return { status: "superseded" };
  if (source.kind === "folder") {
    const grant = await client.grantWorkspace({ selectionToken: source.selection.selectionToken });
    return isCurrent() ? { status: "selected", grant } : { status: "superseded" };
  }
  const hasAccess = async () => (await client.listWorkspaceGrants())
    .some((grant) => grant.workspaceId === source.workspaceId && grant.readiness === "ready");
  const ready = await hasAccess();
  if (!isCurrent()) return { status: "superseded" };
  if (!ready) return { status: "grant-required" };
  try {
    const grant = await client.selectWorkspaceGrant(source.workspaceId);
    return isCurrent() ? { status: "selected", grant } : { status: "superseded" };
  } catch (error) {
    // Selection itself may invalidate a stale physical grant. Only prompt
    // after the server confirms this, never for a transient probe failure.
    if (!isCurrent()) return { status: "superseded" };
    const stillReady = await hasAccess();
    if (!isCurrent()) return { status: "superseded" };
    if (!stillReady) return { status: "grant-required" };
    throw error;
  }
}
