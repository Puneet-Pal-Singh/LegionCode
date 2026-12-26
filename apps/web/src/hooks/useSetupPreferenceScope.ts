import { useMemo } from "react";
import { SessionStateService } from "../services/SessionStateService";

/** Setup owns a preference address, never a persisted execution identity. */
export function useSetupPreferenceScope(
  userId: string | undefined,
  workspaceId: string | null | undefined,
  hasActiveSession: boolean,
) {
  return useMemo(() => {
    // undefined means the selection is pending. null is a valid first visit.
    if (!userId || workspaceId === undefined || hasActiveSession) return null;
    if (workspaceId === null) {
      return SessionStateService.createSetupSession({ userId, workspaceId });
    }
    return SessionStateService.loadOrCreateSetupSession({ userId, workspaceId });
  }, [userId, workspaceId, hasActiveSession]);
}
