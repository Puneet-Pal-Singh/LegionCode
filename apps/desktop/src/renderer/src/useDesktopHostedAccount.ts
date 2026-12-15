import { useCallback, useEffect, useRef, useState } from "react";
import type { HostedAccountCommand, HostedAccountSnapshot } from "../../shared/hosted-account";

type AccountOperation = Exclude<HostedAccountCommand["operation"], "delete-account">
  | Extract<HostedAccountCommand, { operation: "delete-account" }>;

export interface DesktopHostedAccountControls {
  snapshot: HostedAccountSnapshot | null;
  busy: boolean;
  error: string | null;
  refresh(): Promise<HostedAccountSnapshot | null>;
  perform(operation: AccountOperation): Promise<HostedAccountSnapshot | null>;
}

/** Safe account metadata only. Main retains the private cookie jar and request custody. */
export function useDesktopHostedAccount(): DesktopHostedAccountControls {
  const [snapshot, setSnapshot] = useState<HostedAccountSnapshot | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  const revision = useRef(0);
  const command = useRef<{ operation: AccountOperation; promise: Promise<HostedAccountSnapshot | null> } | null>(null);

  const invoke = useCallback((operation: AccountOperation): Promise<HostedAccountSnapshot | null> => {
    const captured = ++revision.current;
    setBusy(true);
    setError(null);
    return window.desktop.hostedAccount(typeof operation === "string" ? { operation } : operation).then((next) => {
      if (!mounted.current || captured !== revision.current) return null;
      setSnapshot(next);
      return next;
    }).catch(() => {
      if (mounted.current && captured === revision.current) {
        setError("Hosted account connection could not be checked. Try again.");
      }
      return null;
    }).finally(() => {
      if (mounted.current && captured === revision.current) setBusy(false);
    });
  }, []);
  const refresh = useCallback(() => invoke("status"), [invoke]);
  const perform = useCallback((operation: AccountOperation) => {
    if (command.current) {
      if (command.current.operation === operation) return command.current.promise;
      setError("Another account operation is still pending.");
      return Promise.resolve(null);
    }
    const original = invoke(operation);
    const pending = { operation, promise: original };
    command.current = pending;
    void original.finally(() => { if (command.current === pending) command.current = null; });
    return original;
  }, [invoke]);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    const revalidate = () => { if (!command.current) void refresh(); };
    window.addEventListener("online", revalidate);
    window.addEventListener("offline", revalidate);
    const timer = window.setInterval(revalidate, 120000);
    return () => {
      mounted.current = false;
      revision.current += 1;
      window.removeEventListener("online", revalidate);
      window.removeEventListener("offline", revalidate);
      window.clearInterval(timer);
    };
  }, [refresh]);
  return { snapshot, busy, error, refresh, perform };
}
