import { useEffect, useState } from "react";
import type { DesktopCloudProjects } from "./useDesktopHostedSessions";

type Request = { owner: string | null; target: string; refreshed: boolean };

export function useCloudThreadLink(
  { accountId, accountKey, metadataClient, sessions }: DesktopCloudProjects,
  open: (sessionId: string) => void,
) {
  const [request, setRequest] = useState<Request | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    const receive = async () => {
      if (!current) return;
      try {
        const target = await window.desktop.takeCloudThread();
        if (!current || !target) return;
        setError(null);
        setRequest({ owner: accountKey, target, refreshed: false });
      } catch {
        if (current) setError("Couldn’t open the Cloud link.");
      }
    };
    const unsubscribe = window.desktop.onCloudThreadRequested(receive);
    // Subscribe before draining startup. Skip a discarded StrictMode mount.
    queueMicrotask(receive);
    return () => { current = false; unsubscribe(); };
  }, [accountKey]);

  useEffect(() => {
    if (!request) return;
    if (!accountKey || request.owner !== accountKey) {
      setRequest(null);
      setError("Opening this chat requires an online account with Cloud access.");
      return;
    }
    if (!metadataClient || sessions.loading || sessions.mutating) return;
    const match = sessions.sessions.find(session =>
      session.userId === accountId && session.archivedAt === null &&
      (session.id === request.target || session.threadId === request.target));
    // A running window can predate the linked session. Refresh its owned
    // list once, without looking up arbitrary IDs or creating a chat.
    if (!match && !request.refreshed) {
      setRequest({ ...request, refreshed: true });
      void sessions.reload();
      return;
    }
    setRequest(null);
    if (match) open(match.id);
    else setError("This chat is unavailable in this account.");
  }, [accountId, accountKey, metadataClient, open, request, sessions]);

  return { error, dismiss: () => setError(null) };
}
