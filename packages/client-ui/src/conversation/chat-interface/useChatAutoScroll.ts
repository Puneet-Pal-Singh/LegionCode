import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";

const BOTTOM_FOLLOW_THRESHOLD_PX = 120;

export function isChatNearBottom(
  element: Pick<HTMLElement, "clientHeight" | "scrollHeight" | "scrollTop">,
): boolean {
  return (
    element.scrollHeight - element.scrollTop - element.clientHeight <=
    BOTTOM_FOLLOW_THRESHOLD_PX
  );
}

interface UseChatAutoScrollOptions {
  activeRun: boolean;
  latestMessageKey: string | null;
  /** History can extend the transcript without a new local prompt. */
  followOnMessageChange?: boolean;
  lifecycleSequence: number;
  placeholderVisible: boolean;
  scopeKey: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  historyNavigation?: { readonly key: string; readonly intent: "earlier" | "newer" | "latest" };
}

/**
 * Keeps canonical live continuation visible without stealing the scroll position
 * from someone who has deliberately moved up to read older transcript content.
 */
export function useChatAutoScroll({
  activeRun,
  latestMessageKey,
  followOnMessageChange = true,
  lifecycleSequence,
  placeholderVisible,
  scopeKey,
  scrollRef,
  historyNavigation,
}: UseChatAutoScrollOptions): void {
  const followBottomRef = useRef(true);
  const previousMessageKeyRef = useRef<string | null>(null);
  const previousPlaceholderRef = useRef(true);
  const previousScopeKeyRef = useRef<string | null>(null);
  const pendingFrame = useRef<{ id: number; intent: "follow" | "start" | "end" } | null>(null);
  const previousNavigationKeyRef = useRef<string | null>(null);

  const cancelScroll = useCallback(() => {
    if (!pendingFrame.current) return;
    cancelAnimationFrame(pendingFrame.current.id);
    pendingFrame.current = null;
  }, []);

  const scheduleScroll = useCallback((intent: "follow" | "start" | "end" = "follow") => {
    // A stream update and a resize can arrive before the same paint.
    if (pendingFrame.current || !scrollRef.current) return;
    const id = requestAnimationFrame(() => {
      pendingFrame.current = null;
      const element = scrollRef.current;
      if (!element) return;
      element.scrollTo({ top: intent === "start" ? 0 : element.scrollHeight, behavior: "auto" });
    });
    pendingFrame.current = { id, intent };
  }, [scrollRef]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;

    const updateFollowState = () => {
      followBottomRef.current = isChatNearBottom(element);
      if (!followBottomRef.current && pendingFrame.current?.intent === "follow") cancelScroll();
    };
    element.addEventListener("scroll", updateFollowState, { passive: true });

    const content = element.firstElementChild;
    const resizeObserver =
      !activeRun || placeholderVisible || typeof ResizeObserver === "undefined" || !content
        ? null
        : new ResizeObserver(() => {
            if (followBottomRef.current) scheduleScroll();
          });
    if (content) resizeObserver?.observe(content);

    return () => {
      element.removeEventListener("scroll", updateFollowState);
      resizeObserver?.disconnect();
    };
  }, [activeRun, placeholderVisible, scopeKey, scrollRef, scheduleScroll, cancelScroll]);

  useLayoutEffect(() => cancelScroll, [cancelScroll, scopeKey]);

  useLayoutEffect(() => {
    const loaderRevealed = previousPlaceholderRef.current;
    const scopeChanged = previousScopeKeyRef.current !== scopeKey;
    const messageChanged = previousMessageKeyRef.current !== latestMessageKey;

    previousPlaceholderRef.current = placeholderVisible;
    previousScopeKeyRef.current = scopeKey;
    previousMessageKeyRef.current = latestMessageKey;

    if (placeholderVisible) {
      cancelScroll();
      return;
    }

    if (historyNavigation && previousNavigationKeyRef.current !== historyNavigation.key) {
      cancelScroll();
      previousNavigationKeyRef.current = historyNavigation.key;
      followBottomRef.current = historyNavigation.intent === "latest";
      scheduleScroll(historyNavigation.intent === "newer" ? "start" : "end");
      return;
    }

    if (scopeChanged || loaderRevealed || (messageChanged && followOnMessageChange)) {
      // A new prompt must supersede any queued follow of the previous row.
      cancelScroll();
      followBottomRef.current = true;
      scheduleScroll("end");
      return;
    }

    // Leave the browser anchored to the visible row while reading older history.
    if (followBottomRef.current) {
      scheduleScroll();
    }
  }, [
    activeRun,
    latestMessageKey,
    followOnMessageChange,
    lifecycleSequence,
    placeholderVisible,
    scopeKey,
    scheduleScroll,
    cancelScroll,
    historyNavigation?.key,
    historyNavigation?.intent,
  ]);
}
