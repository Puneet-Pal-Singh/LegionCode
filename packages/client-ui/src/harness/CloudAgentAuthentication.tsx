import type { HarnessKind } from "@repo/platform-protocol";
import { useState, type ReactNode } from "react";
import { AgentSignInMethods, type AgentSignInMethod } from "./AgentSignInMethods.js";
import { harnessLabels } from "./HarnessConnectionSetup.js";

export type DeviceAgentRequest = {
  harness: HarnessKind;
  method: Exclude<AgentSignInMethod, "key">;
};

export function CloudAgentAuthentication({ harness, locked, openDevice, children }: {
  harness: HarnessKind;
  locked: boolean;
  openDevice?: (request: DeviceAgentRequest) => void;
  children: ReactNode;
}) {
  // Only API keys belong to the hosted workspace. Local methods are navigation,
  // never authorizations to copy an account or start a CLI.
  const [method, setMethod] = useState<AgentSignInMethod>("key");
  const codex = harness === "codex";
  const title = method === "chatgpt" ? "ChatGPT sign-in" : harnessLabels[harness] + " CLI";
  return (
    <section className="lc-agent-auth">
      <h3>Authentication</h3>
      {harness !== "opencode" && (
        <AgentSignInMethods codex={codex} method={method} disabled={locked} onChange={setMethod} />
      )}
      {method === "key" ? children : (
        <div className="lc-agent-method">
          <div>
            <h3>{title}</h3>
            <p>{openDevice
              ? "This account stays on this computer. Cloud drafts use an API key."
              : "Open a local project in LegionCode Desktop and go to Settings → Coding agents. Cloud drafts use an API key."}</p>
          </div>
          {openDevice && <button type="button" disabled={locked}
            className="lc-key-action lc-agent-primary shrink-0"
            onClick={() => openDevice({ harness, method })}>
            Open local settings
          </button>}
        </div>
      )}
    </section>
  );
}
