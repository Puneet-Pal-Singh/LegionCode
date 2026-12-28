import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LoaderCircle } from "lucide-react";
import {
  AppServerClientError, AppServerTransportError, cloudDestination,
  type AppServerClient, type HostedWorkspaceConfiguration,
} from "@legioncode/sdk";
import { CloudDestinationToast } from "./WorkspaceToast.js";

type Options = {
  client?: Pick<AppServerClient, "updateHostedWorkspaceConfiguration"> | null;
  scope: string;
  sessionId?: string;
  workspaceId?: string | null;
  repository?: string | null;
  branch?: string | null;
  destination?: HostedWorkspaceConfiguration;
  input: string;
  mode: string;
  productMode: string;
  reload: () => void;
};

function describeFailure(error: unknown) {
  if (error instanceof AppServerClientError) {
    if (error.serverError) return error.message;
    if (error.cause instanceof AppServerTransportError && error.cause.code === "timeout")
      return "Cloud took too long to confirm the checkout. Check the destination before sending again.";
  }
  return "Cloud couldn’t confirm the checkout. Reload the destination before sending again.";
}

// Web and Desktop can both open an idle saved chat. Pin the displayed revision
// before its first turn. Never send automatically after an uncertain response.
export function useCloudDraftCheckout({ client, scope, sessionId, workspaceId, repository, branch, destination, input, mode, productMode, reload }: Options) {
  const [status, setStatus] = useState<{ scope: string; error?: string }>();
  const pending = useRef<{ changed: boolean } | null>(null);
  useLayoutEffect(() => {
    if (pending.current) pending.current.changed = true;
  }, [destination, input, mode, productMode]);
  useLayoutEffect(() => {
    setStatus(undefined);
    return () => { pending.current = null; };
  }, [scope, sessionId, workspaceId, repository, branch, client]);

  async function verify() {
    if (pending.current) return false;
    if (!client || !sessionId || !workspaceId || !repository || !destination ||
        destination.workspaceId !== workspaceId || destination.repository.fullName !== repository ||
        destination.selectedBranch !== branch) {
      setStatus({ scope, error: "Confirm the Cloud project, branch and environment before sending." });
      return false;
    }
    let target;
    try {
      target = cloudDestination(destination);
    } catch (error) {
      setStatus({ scope, error: error instanceof Error ? error.message : "Check the selected Cloud environment." });
      return false;
    }
    const request = { changed: false };
    pending.current = request;
    setStatus({ scope });
    try {
      await client.updateHostedWorkspaceConfiguration({
        workspaceId, expectedVersion: destination.version,
        patch: { pin: { sessionId, destination: target } },
      });
      if (pending.current !== request) return false;
      if (request.changed) {
        setStatus({ scope, error: "The draft or destination changed during checkout. Review it and send again." });
        return false;
      }
      setStatus(undefined);
      return true;
    } catch (error) {
      if (pending.current === request) setStatus({ scope, error: describeFailure(error) });
      return false;
    } finally {
      if (pending.current === request) pending.current = null;
    }
  }

  const visible = status?.scope === scope ? status : undefined;
  const notice = !visible ? null : visible.error
    ? <CloudDestinationToast message={visible.error} onDismiss={() => setStatus(undefined)} onReload={reload} />
    : createPortal(<div role="status" className="ui-surface-popover fixed left-1/2 top-14 z-[160] flex -translate-x-1/2 items-center gap-2 px-4 py-2 text-sm">
        <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" /> Checking Cloud checkout…
      </div>, document.body);
  return { verify, notice, checking: Boolean(visible && !visible.error) };
}
