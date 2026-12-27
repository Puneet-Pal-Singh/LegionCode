import { Cloud, Laptop, MessageCircle } from "lucide-react";

export interface StartedChatInfo {
  title: string;
  location: "Local" | "Cloud";
  phase: string;
}

export function StartedChatLabel({ title, location, phase }: StartedChatInfo) {
  const Icon = location === "Cloud" ? Cloud : Laptop;
  return <>
    <MessageCircle aria-hidden size="1.1em" className="shrink-0 text-[#71baff]" />
    <span className="flex min-w-0 flex-1 flex-col gap-x-2 @sm:flex-row @sm:items-center">
      <span className="flex min-w-0 items-center gap-2">
        <span dir="auto" className="truncate">{title}</span>
        <span title={location} className="shrink-0 text-[var(--lc-color-text-secondary)]">
          <Icon aria-hidden size="1em" />
          <span className="sr-only">{location}</span>
        </span>
      </span>
      {phase !== "Completed" && phase !== "Failed" && (
        <span className="truncate text-[var(--lc-color-text-secondary)] @sm:shrink-0">{phase}</span>
      )}
    </span>
  </>;
}
