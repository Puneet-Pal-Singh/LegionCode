import { createContext } from "react";
import type { AppServerClient } from "@legioncode/sdk";
import type { LocalTurnConfigurationOptions, LocalWorkspaceGrant } from "@repo/platform-protocol";

// Always supplied by the local controller. A hosted client cannot stand in for a device grant.
export const DesktopSettingsScope = createContext<{
  client: AppServerClient | null;
  workspace: LocalWorkspaceGrant | null;
  commandExecution?: LocalTurnConfigurationOptions["commandExecution"];
  worktreesAvailable: boolean;
}>({ client: null, workspace: null, worktreesAvailable: false });
