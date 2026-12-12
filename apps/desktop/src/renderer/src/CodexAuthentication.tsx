import { ProviderIcon } from "@legioncode/client-ui";
import { Check, LogOut, Play, Terminal } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { DesktopCodexSignInStatus } from "../../shared/desktop-api";

type AccountState = DesktopCodexSignInStatus["state"] | "checking";

const statusLabels: Record<AccountState, string> = {
  checking: "Checking sign-in…",
  chatgpt: "Connected",
  api_key: "Connected",
  signed_out: "Signed out",
  not_found: "Choose a Codex executable below, then refresh.",
  unavailable:
    "Couldn’t verify sign-in. Check the executable below and refresh.",
};

export function CodexAuthentication({
  account,
  details,
  loading,
  login,
  logout,
  terminal,
}: {
  account: AccountState;
  details?: { label: string; plan: string | null } | null;
  loading: boolean;
  login: () => void;
  logout: () => void;
  terminal: ReactNode;
}) {
  // Both paths use the local profile. Choosing a sign-in flow never changes credentials.
  const [choice, setChoice] = useState<"chatgpt" | "cli">();
  const method = choice ?? (account === "api_key" ? "cli" : "chatgpt");
  const connected = account === "chatgpt" || account === "api_key";
  const pending = loading || account === "checking";
  const profile = account === "chatgpt" ? details : null;
  return (
    <section className="lc-agent-auth">
      <h3>Authentication</h3>
      <div
        className="lc-agent-options"
        role="group"
        aria-label="Sign-in method"
      >
        <button
          type="button"
          className="lc-agent-option"
          aria-pressed={method === "chatgpt"}
          onClick={() => setChoice("chatgpt")}
        >
          <ProviderIcon providerId="openai" />
          ChatGPT
          {method === "chatgpt" && <Check size={16} aria-hidden />}
        </button>
        <button
          type="button"
          className="lc-agent-option"
          aria-pressed={method === "cli"}
          onClick={() => setChoice("cli")}
        >
          <Terminal size={22} aria-hidden />
          CLI
          {method === "cli" && <Check size={16} aria-hidden />}
        </button>
      </div>
      <p
        role="status"
        className="lc-agent-identity"
        data-connected={!pending && connected}
      >
        {pending ? statusLabels.checking : statusLabels[account]}
      </p>
      {!pending && connected && (
        <dl className="lc-agent-facts">
          <div>
            <dt>Provider</dt>
            <dd>OpenAI</dd>
          </div>
          {profile?.plan && (
            <div>
              <dt>Plan</dt>
              <dd>{profile.plan}</dd>
            </div>
          )}
          <div>
            <dt>Auth</dt>
            <dd>
              {account === "api_key" ? "API key via CLI" : "ChatGPT login"}
            </dd>
          </div>
          {profile?.label && (
            <div>
              <dt>Account</dt>
              <dd>{profile.label}</dd>
            </div>
          )}
        </dl>
      )}
      {method === "cli" && (
        <>
          {!connected && !pending && (
            <p className="lp-description">
              Run <code>codex login</code> in your terminal, then refresh to use
              that session.
            </p>
          )}
          {terminal}
        </>
      )}
      <div className="lc-agent-buttons">
        {method === "chatgpt" && (
          <button
            type="button"
            className="lp-button"
            disabled={pending || account === "not_found"}
            onClick={login}
          >
            <Play size={14} aria-hidden />
            {account === "chatgpt" ? "Change account" : "Sign in with ChatGPT"}
          </button>
        )}
        {!pending && connected && (
          <button type="button" className="lp-button" onClick={logout}>
            <LogOut size={14} aria-hidden />
            Sign out
          </button>
        )}
      </div>
    </section>
  );
}
