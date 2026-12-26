import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { ProductMode, RunMode } from "@repo/shared-types";
import type { HostedSessionWorkspaceContext } from "@legioncode/sdk";
import { useChat, type UseChatResult } from "../../hooks/useChat";
import { resolveHydratedChatImageSource } from "../chat/chatMessageImagePresentation";
import {
  projectSavedChatSources,
  type SavedChatSourcesProjection,
} from "../../lib/saved-chat-sources";
import { useSessionProductMode } from "../agent/hooks/useSessionProductMode";

export interface SessionConversationSurfaceContext {
  chat: UseChatResult;
  productMode: ProductMode;
  setProductMode: (mode: ProductMode) => void;
  savedSources: SavedChatSourcesProjection;
  showWorkspace: boolean;
  registerFileCreatedRefresh: (callback: (() => void) | null) => void;
}

export interface SessionSummaryContext {
  savedSources: SavedChatSourcesProjection;
  hasConversationActivity: boolean;
}

interface SessionConversationSurfaceProps {
  sessionId: string;
  runId?: string;
  turnSignal?: string;
  mode?: RunMode;
  initialProductMode?: ProductMode;
  onInitialProductModeConsumed: (mode: ProductMode) => void;
  onServerProjectionAvailable?: () => void;
  onSummaryContextChange?: (context: SessionSummaryContext) => void;
  onRunIdChange?: (runId: string) => void;
  workspaceContext?: HostedSessionWorkspaceContext | null;
  isSessionPersistenceReady: boolean;
  hasQueuedIntent: boolean;
  children: (context: SessionConversationSurfaceContext) => ReactNode;
}

/** One transcript and history owner for the lifetime of a saved session. */
export function SessionConversationSurface({
  sessionId,
  runId,
  turnSignal,
  mode,
  initialProductMode,
  onInitialProductModeConsumed,
  onServerProjectionAvailable,
  onSummaryContextChange,
  onRunIdChange,
  workspaceContext,
  isSessionPersistenceReady,
  hasQueuedIntent,
  children,
}: SessionConversationSurfaceProps) {
  const { productMode, setProductMode } = useSessionProductMode(sessionId, initialProductMode);
  useEffect(() => {
    if (initialProductMode !== undefined) onInitialProductModeConsumed(initialProductMode);
  }, [initialProductMode, onInitialProductModeConsumed]);
  const [fileCreatedRefresh, setFileCreatedRefresh] = useState<
    (() => void) | null
  >(null);
  const registerFileCreatedRefresh = useCallback(
    (callback: (() => void) | null) => {
      setFileCreatedRefresh(() => callback);
    },
    [setFileCreatedRefresh],
  );
  const refreshCreatedFile = useCallback(
    () => fileCreatedRefresh?.(),
    [fileCreatedRefresh],
  );

  const chat = useChat(
    sessionId,
    runId,
    refreshCreatedFile,
    mode,
    productMode,
    onServerProjectionAvailable,
    isSessionPersistenceReady,
    onRunIdChange,
    workspaceContext,
    turnSignal,
  );
  const savedSources = useMemo(
    () =>
      projectSavedChatSources({
        messages: chat.messages,
        restoredUserMessageIds: chat.restoredUserMessageIds,
        hydrationStatus: chat.hydrationStatus,
        isHydrating: chat.isHydrating,
        hasHydrated: chat.hasHydrated,
        hydrationError: chat.hydrationError,
        resolveImageSource: resolveHydratedChatImageSource,
      }),
    [
      chat.hydrationError,
      chat.hydrationStatus,
      chat.hasHydrated,
      chat.isHydrating,
      chat.messages,
      chat.restoredUserMessageIds,
    ],
  );
  const hasConversationActivity = chat.messages.length > 0 ||
    chat.isLoading || chat.activeTurnProjection.isActive ||
    chat.activeTurnProjection.isTransportPending;
  useEffect(() => {
    onSummaryContextChange?.({ savedSources, hasConversationActivity });
  }, [onSummaryContextChange, savedSources, hasConversationActivity]);
  const showWorkspace =
    isSessionPersistenceReady &&
    (hasQueuedIntent ||
      hasConversationActivity ||
      Boolean(chat.error) ||
      !chat.hasHydrated ||
      chat.hydrationStatus !== "empty");

  return children({
    chat,
    productMode,
    setProductMode,
    savedSources,
    showWorkspace,
    registerFileCreatedRefresh,
  });
}
