import { createContext } from "react";
import type { HostedSessionWorkspaceContext } from "../../services/api/sessionMetadata";

/** The verified shell outlives a selected chat. Only a prompt already
 * acquired by that chat may use this check after the view detaches. */
export const SessionSubmissionContext = createContext<(
  (context: HostedSessionWorkspaceContext, runId: string) => boolean
) | null>(null);
