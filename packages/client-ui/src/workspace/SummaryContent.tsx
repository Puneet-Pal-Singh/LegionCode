import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import type { ChatInterfaceViewProps } from "../conversation/chat-interface/ChatInterfaceView.js";

type Conversation = Pick<ChatInterfaceViewProps,
  "completedTurnReview" | "chatEntries" | "resolveHydratedImageSource" | "selectCanonicalTurnReview" | "onReviewOpen"
>;
interface Composer {
  createOutput?: () => void;
  addSource?: () => void;
}

// Only the open summary consumes these views. Publishing never re-renders the transcript.
const PublishConversation = createContext<((value: Conversation | null) => void) | null>(null);
const PublishComposer = createContext<((value: Composer | null) => void) | null>(null);
const ConversationView = createContext<Conversation | null>(null);
const ComposerActions = createContext<Composer | null>(null);

export function SummaryContentProvider({ open, children }: { open: boolean; children: ReactNode }) {
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [composer, setComposer] = useState<Composer | null>(null);
  return (
    <PublishConversation.Provider value={open ? setConversation : null}>
      <PublishComposer.Provider value={open ? setComposer : null}>
        <ConversationView.Provider value={conversation}>
          <ComposerActions.Provider value={composer}>{children}</ComposerActions.Provider>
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
  return { conversation: useContext(ConversationView), composer: useContext(ComposerActions) };
}
