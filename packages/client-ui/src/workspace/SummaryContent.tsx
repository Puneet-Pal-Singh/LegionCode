import { createContext, useContext, useLayoutEffect, useRef, useState, type RefObject, type ReactNode } from "react";
import type { ChatInterfaceViewProps } from "../conversation/chat-interface/ChatInterfaceView.js";

type Conversation = Pick<ChatInterfaceViewProps,
  "completedTurnReview" | "chatEntries" | "resolveHydratedImageSource" | "selectCanonicalTurnReview" | "onReviewOpen"
>;
interface Composer {
  addOutput?: () => void;
  addSource?: () => void;
}

// Request transcript data only while the summary or the Sources tab is visible.
const ViewingSources = createContext<((value: boolean) => void) | null>(null);
const SourcesTarget = createContext<RefObject<(() => void) | null> | null>(null);

export function useSourcesTab(open: () => void) {
  const target = useContext(SourcesTarget);
  useLayoutEffect(() => {
    if (!target) return;
    target.current = open;
    return () => { if (target.current === open) target.current = null; };
  }, [target, open]);
}

export function useViewingSources() {
  const viewing = useContext(ViewingSources);
  useLayoutEffect(() => {
    viewing?.(true);
    return () => viewing?.(false);
  }, [viewing]);
}

const PublishConversation = createContext<((value: Conversation | null) => void) | null>(null);
const PublishComposer = createContext<((value: Composer | null) => void) | null>(null);
const ConversationView = createContext<Conversation | null>(null);
const ComposerActions = createContext<Composer | null>(null);

export function SummaryContentProvider({ open, children }: { open: boolean; children: ReactNode }) {
  const [viewingSources, setViewingSources] = useState(false);
  const target = useRef<(() => void) | null>(null);
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [composer, setComposer] = useState<Composer | null>(null);
  return (
    <PublishConversation.Provider value={open || viewingSources ? setConversation : null}>
      <PublishComposer.Provider value={open ? setComposer : null}>
        <ConversationView.Provider value={conversation}>
          <ComposerActions.Provider value={composer}>
            <SourcesTarget.Provider value={target}>
              <ViewingSources.Provider value={setViewingSources}>{children}</ViewingSources.Provider>
            </SourcesTarget.Provider>
          </ComposerActions.Provider>
        </ConversationView.Provider>
      </PublishComposer.Provider>
    </PublishConversation.Provider>
  );
}

export function useSummaryConversation(view: Conversation | null) {
  const publish = useContext(PublishConversation);
  useLayoutEffect(() => {
    if (!publish || !view) return;
    publish(view);
    return () => publish(null);
  }, [publish, view]);
}

export function useSummaryComposer(actions: Composer | null) {
  const publish = useContext(PublishComposer);
  useLayoutEffect(() => {
    if (!publish || !actions) return;
    publish(actions);
    return () => publish(null);
  }, [publish, actions]);
}

export function useSummaryContent() {
  return { conversation: useContext(ConversationView), composer: useContext(ComposerActions), sourcesTarget: useContext(SourcesTarget) };
}
