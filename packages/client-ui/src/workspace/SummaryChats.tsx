import { Cloud, Laptop } from "lucide-react";
import { useStartedChats } from "../conversation/hosted/StartedChatDirectory.js";
import { SummarySection, summaryActionClass, summaryRowClass } from "./SummaryRows.js";

export function SummaryChats({ close }: { close: () => void }) {
  const chats = useStartedChats();
  if (!chats.length) return null;
  return <SummarySection label="Created chats" count={chats.length}>
    <div className="max-h-60 overflow-y-auto overscroll-contain">
      {chats.map(chat => {
        const Icon = chat.location === "Cloud" ? Cloud : Laptop;
        return <button type="button" key={chat.location + chat.id}
          className={summaryRowClass + " " + summaryActionClass}
          title={chat.title + " · " + chat.location + " · " + chat.phase}
          onClick={() => { close(); chat.open(); }}>
          <Icon aria-hidden size={17} className="shrink-0" />
          <span className="sr-only">{chat.location}</span>
          <span dir="auto" className="lc-summary-title">{chat.title}</span>
          <span className="max-w-[48%] shrink-0 truncate text-[var(--lc-color-text-secondary)]">{chat.phase}</span>
        </button>;
      })}
    </div>
  </SummarySection>;
}
