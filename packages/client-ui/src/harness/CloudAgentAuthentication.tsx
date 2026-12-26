import type { HarnessKind } from "@repo/platform-protocol";
import { useState, type ReactNode } from "react";
import { AgentSignInMethods, type AgentSignInMethod } from "./AgentSignInMethods.js";
import { harnessLabels } from "./HarnessConnectionSetup.js";

export type DeviceAgentRequest = {
  harness: HarnessKind;
  method: Exclude<AgentSignInMethod, "key">;
};

export function CloudAgentAuthentication({ harness, locked, children }: {
  harness: HarnessKind;
  locked: boolean;
  children: ReactNode;
}) {
  // Browser sessions can only use saved workspace credentials.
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
            <p>Open LegionCode Desktop and go to Settings → Coding agents. Cloud drafts use an API key.</p>
          </div>
        </div>
      )}
    </section>
  );
}
