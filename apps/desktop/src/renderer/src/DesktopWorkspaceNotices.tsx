import { ChatErrorNotice, type ChatErrorNoticeProps } from "@legioncode/client-ui";
import { createContext, useContext, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

const NoticeTarget = createContext<HTMLDivElement | null>(null);

export function DesktopWorkspaceNotices({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  return (
    <NoticeTarget.Provider value={target}>
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          ref={setTarget}
          aria-label="Workspace notifications"
          role="region"
          className="absolute top-3 right-3 z-20 max-h-[45%] w-[min(28rem,calc(100%-1.5rem))] space-y-2 overflow-y-auto empty:hidden"
        />
        {children}
      </div>
    </NoticeTarget.Provider>
  );
}

export function DesktopNotice({ children }: { children: ReactNode }) {
  const target = useContext(NoticeTarget);
  return target ? createPortal(children, target) : null;
}

export function DesktopErrorNotice(props: ChatErrorNoticeProps) {
  return (
    <DesktopNotice>
      <div className="rounded-lg border border-zinc-700 bg-[#1c1c1f] px-3 py-2 shadow-lg">
        <ChatErrorNotice {...props} />
      </div>
    </DesktopNotice>
  );
}
