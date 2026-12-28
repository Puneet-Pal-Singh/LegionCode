import { loadStoredProductMode, newChatProductMode, persistProductMode, readDevicePreferences, useDevicePreferences } from "@legioncode/client-ui";
import { useCallback, useEffect, useState } from "react";
import { DEFAULT_PRODUCT_MODE, type ProductMode } from "@repo/shared-types";

/** One mounted session owner, with an explicit setup-to-conversation handoff. */
export function useSessionProductMode(
  sessionId: string | undefined,
  initialMode?: ProductMode,
) {
  const createSelection = () => ({
    sessionId,
    productMode: initialMode ?? (sessionId
      ? loadStoredProductMode(sessionId, newChatProductMode(readDevicePreferences().newChatPermissions))
      : DEFAULT_PRODUCT_MODE),
    initialMode,
  });
  const [selection, setSelection] = useState(createSelection);
  let current = selection;
  if (selection.sessionId !== sessionId ||
    (initialMode !== undefined && selection.initialMode !== initialMode)) {
    // Apply a newly handed-off choice before any child can submit its prompt.
    // An effect would leave one commit using the previous/default permission.
    current = createSelection();
    setSelection(current);
  }
  const productMode = current.productMode;
  useEffect(() => {
    if (sessionId && initialMode !== undefined) {
      persistProductMode(sessionId, productMode);
    }
  }, [initialMode, productMode, sessionId]);
  const setProductMode = useCallback((mode: ProductMode) => {
    setSelection({ sessionId, productMode: mode, initialMode });
    if (sessionId) persistProductMode(sessionId, mode);
  }, [initialMode, sessionId]);

  return { productMode, setProductMode };
}

// Setup IDs recur across chats. A temporary override belongs to this draft only.
export function useSetupProductMode(scope: string | undefined) {
  const { newChatPermissions } = useDevicePreferences();
  const [choice, setChoice] = useState<{
    scope: string | undefined;
    preference: typeof newChatPermissions;
    mode: ProductMode;
  }>();
  const current = choice?.scope === scope && choice?.preference === newChatPermissions ? choice : undefined;
  if (choice && !current) setChoice(undefined);
  const setProductMode = useCallback((mode: ProductMode) => {
    setChoice({ scope, preference: newChatPermissions, mode });
  }, [scope, newChatPermissions]);
  return { productMode: current?.mode ?? newChatProductMode(newChatPermissions), setProductMode };
}
