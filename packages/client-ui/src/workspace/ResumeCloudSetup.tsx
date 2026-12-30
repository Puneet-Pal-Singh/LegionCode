import { reviewPrompt } from "@legioncode/sdk/cloud-skills";
import { useEffect, useState } from "react";
import type { EnvironmentProject } from "./CloudEnvironments.js";
import { resolveSetupChat, createSetupLaunch, type SetupLaunch } from "./cloudEnvironmentSetup.js";

// A reload can recover the original instructions, never the one-use permission to send.
export function ResumeCloudSetup({ project, sessionId, title, restore }: {
  project: EnvironmentProject;
  sessionId: string;
  title: string;
  restore: (prompt: string, launch: SetupLaunch) => void;
}) {
  const { client, workspaceId, scopeKey } = project;
  const [retry, setRetry] = useState(0);
  const scope = JSON.stringify([scopeKey, workspaceId, sessionId, title, retry]);
  const [state, setState] = useState<{ scope: string; request?: string; repository?: string; error?: string }>();
  useEffect(() => {
    let current = true;
    async function read() {
      const description = await client.inspectCheckout?.({ sessionId, operation: { kind: "describe" } });
      if (!current) return;
      const setup = await resolveSetupChat(client, workspaceId, description, title);
      if (!current || !setup) return;
      const { matches, pin } = setup;
      if (!matches) {
        setState({ scope, error: "The repositories changed. Start a new setup chat." });
        return;
      }
      setState({ scope, request: reviewPrompt, repository: pin.repositories[0] });
    }
    void read().catch(() => { if (current) setState({ scope, error: "Couldn’t check this setup." }); });
    return () => { current = false; };
  }, [client, workspaceId, scope, sessionId, title]);
  if (state?.scope !== scope) return null;
  const { request, repository, error } = state;
  return <div className="mb-3 text-center text-sm text-zinc-400">
    {error ? <>{error} <button type="button" className="underline" onClick={() => setRetry(n => n + 1)}>Retry</button></>
      : request && repository && <button type="button" className="ui-control-surface px-3 py-2 hover:text-white" onClick={() => {
        const launch = createSetupLaunch(request, repository);
        launch.cancel();
        restore(request, launch);
      }}>Resume setup for {repository}</button>}
  </div>;
}
