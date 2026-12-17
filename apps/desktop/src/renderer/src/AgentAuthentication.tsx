import {
  AgentProviderDialog,
  AgentProviderKey,
  ProviderIcon,
} from "@legioncode/client-ui";
import { ArrowUpRight, Check, KeyRound, LogOut, Terminal } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { DesktopCodexSignInStatus } from "../../shared/desktop-api";
import {
  agentNames,
  agentProviders,
  type AgentProvider,
  type CatalogKind,
  type ProfileCommand,
  type ProfileSnapshot,
} from "../../shared/local-provider-profile";
import type { useDesktopProviderSettings } from "./useDesktopProviderSettings";
import type { useLocalProfile } from "./localProviderProfiles";

type AccessProps = {
  kind: CatalogKind;
  provider: ReturnType<typeof useDesktopProviderSettings>;
  profile: ProfileSnapshot;
  command: (request: ProfileCommand) => Promise<boolean>;
  integrations?: { id: string; name: string; connected: boolean }[];
  setup: (integration?: string) => ReactNode;
};

export function AgentLink({
  kind,
  keys = false,
}: {
  kind: CatalogKind;
  keys?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <button
      type="button"
      className="lc-agent-docs"
      onClick={async () => {
        try {
          await window.desktop.openAgentInstallGuide(
            kind,
            keys ? "keys" : "docs",
          );
          setFailed(false);
        } catch {
          setFailed(true);
        }
      }}
    >
      {failed ? "Retry link" : keys ? "Get key" : "Docs"}{" "}
      <ArrowUpRight size={14} aria-hidden />
    </button>
  );
}

function SavedKeys({
  kind,
  provider,
  profile,
  command,
  setup,
  integrations,
}: AccessProps) {
  const multiple = kind === "opencode";
  const [adding, setAdding] = useState(false);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState("");
  const linked = profile.linked ?? [];
  const ids = agentProviders[kind].filter(
    (id) =>
      provider.catalog.some((p) => p.providerId === id) || linked.includes(id),
  );
  const saved = (id: string) =>
    provider.credentials.some(
      (c) => c.providerId === id && c.status === "present",
    );
  const change = async (id: AgentProvider, enabled: boolean) => {
    setMessage("");
    if (await command({ action: "useProvider", provider: id, enabled }))
      setAdding(false);
  };
  const check = async (id: AgentProvider) => {
    setChecking(true);
    try {
      const models = await provider.loadProviderModels(id);
      setMessage(
        models.length
          ? "Provider returned " + models.length + " models."
          : "No models returned. Check access in Providers.",
      );
    } catch {
      setMessage(
        "Couldn’t check model access. Check the key in Providers and try again.",
      );
    } finally {
      setChecking(false);
    }
  };
  const rows = ids.filter(
    (id) => linked.includes(id) || (!multiple && saved(id)),
  );
  const integrationId = (id: string) => (id === "together" ? "togetherai" : id);
  const connected =
    integrations?.filter(
      (p) => p.connected && !linked.some((id) => integrationId(id) === p.id),
    ) ?? [];
  const entries = [...(integrations ?? [])];
  for (const id of ids) {
    if (!entries.some((item) => item.id === integrationId(id)))
      entries.push({
        id: integrationId(id),
        name:
          provider.catalog.find((p) => p.providerId === id)?.displayName ?? id,
        connected: false,
      });
  }
  const renderProvider = (target: string) => {
    const id = ids.find((id) => integrationId(id) === target);
    const native = integrations?.find((item) => item.id === target);
    if (id && linked.includes(id))
      return (
        <p>
          Linked from Providers. Unlink it on the agent tab to change access.
        </p>
      );
    return (
      <>
        {native && setup(target)}
        {id &&
          !(multiple && profile.prefs.serverUrl) &&
          (saved(id) ? (
            <button
              type="button"
              className="lc-key-action"
              onClick={() => {
                setAdding(false);
                void change(id, true);
              }}
            >
              Use saved key
            </button>
          ) : (
            <AgentProviderKey
              provider={provider}
              ids={[id]}
              save={({ providerId, secret }) =>
                provider.saveAgentKey(providerId, secret.trim())
              }
              done={() => {
                setAdding(false);
                void change(id, true);
              }}
            />
          ))}
      </>
    );
  };
  return (
    <div className="lc-agent-keys">
      {multiple && (
        <div className="lc-agent-method">
          <div>
            <h3>Providers</h3>
            <p>
              {integrations
                ? linked.length + connected.length + " configured"
                : linked.length + " linked from LegionCode"}
              {connected.length > 0 &&
                " · " + connected.map((p) => p.name).join(", ")}
            </p>
          </div>
          <div className="lc-agent-buttons">
            {profile.prefs.serverUrl && setup()}
            {!profile.prefs.serverUrl && (
              <button
                type="button"
                className="lc-key-action lc-agent-primary"
                aria-haspopup="dialog"
                onClick={() => setAdding(true)}
              >
                {linked.length + connected.length
                  ? "Add provider"
                  : "Add your first provider"}
              </button>
            )}
          </div>
        </div>
      )}
      {multiple && adding && (
        <AgentProviderDialog
          entries={entries.map((p) => ({
            ...p,
            connected:
              p.connected || linked.some((id) => integrationId(id) === p.id),
          }))}
          close={() => setAdding(false)}
          renderProvider={renderProvider}
          footer={!integrations?.length ? setup() : undefined}
        />
      )}
      {profile.invalidLinks && (
        <p role="alert">
          A key or installation changed. Unlink and reconnect the affected
          providers.
        </p>
      )}
      {rows.map((id) => {
        const selected = linked.includes(id);
        return (
          <div key={id} className="lc-agent-method">
            <div className="lc-agent-brand">
              <ProviderIcon providerId={id} />
              <div>
                <h3>
                  {provider.catalog.find((p) => p.providerId === id)
                    ?.displayName ?? id}
                </h3>
                <p>
                  {selected
                    ? profile.invalidLinks
                      ? "Reconnect to use this key"
                      : "Linked for new local CLI sessions"
                    : "Saved in Providers"}
                </p>
              </div>
            </div>
            <div className="lc-agent-buttons">
              {selected && saved(id) && !profile.invalidLinks && (
                <button
                  type="button"
                  className="lp-button"
                  disabled={checking}
                  onClick={() => void check(id)}
                >
                  Check access
                </button>
              )}
              <button
                type="button"
                className="lc-key-action"
                disabled={checking}
                onClick={() => void change(id, !selected)}
              >
                {selected ? "Unlink" : "Use saved key"}
              </button>
            </div>
          </div>
        );
      })}
      {message && <p role="status">{message}</p>}
      {!multiple && !rows.length && ids[0] && (
        <>
          {renderProvider(ids[0])}
          <AgentLink kind={kind} keys />
        </>
      )}
      {!multiple && !ids.length && (
        <p role="status">Provider unavailable on this device.</p>
      )}
    </div>
  );
}

export function AgentAuthentication(
  props: AccessProps & {
    account: DesktopCodexSignInStatus["state"] | "checking";
    state: ReturnType<typeof useLocalProfile>;
    actions: ReactNode;
  },
) {
  const { kind, account, state, profile, actions, command, setup } = props;
  const [choice, setChoice] = useState<"chatgpt" | "cli" | "key">();
  const codex = kind === "codex";
  const linked = profile.linked?.[0];
  const method =
    choice ??
    (linked ? "key" : codex && account !== "api_key" ? "chatgpt" : "cli");
  const access = state?.catalog?.access;
  const connected = codex
    ? account === "chatgpt" || account === "api_key"
    : access === "connected";
  const pending = state?.loading || (codex && account === "checking");
  const details =
    codex && account !== "chatgpt" ? null : state?.catalog?.account;
  const signedOut = codex ? account === "signed_out" : access === "signed_out";
  const methods = [
    ...(codex
      ? [
          {
            id: "chatgpt" as const,
            label: "ChatGPT",
            icon: <ProviderIcon providerId="openai" />,
          },
        ]
      : []),
    {
      id: "cli" as const,
      label: "CLI",
      icon: <Terminal size={22} aria-hidden />,
    },
    {
      id: "key" as const,
      label: "API key",
      icon: <KeyRound size={22} aria-hidden />,
    },
  ];
  if (kind === "opencode")
    return <SavedKeys {...props} integrations={state?.catalog?.integrations} />;
  return (
    <section className="lc-agent-auth">
      <h3>Authentication</h3>
      <div
        className="lc-agent-options"
        role="group"
        aria-label="Sign-in method"
      >
        {methods.map((item) => (
          <button
            type="button"
            className="lc-agent-option"
            key={item.id}
            aria-pressed={method === item.id}
            onClick={() => setChoice(item.id)}
          >
            {item.icon}
            {item.label}
            {method === item.id && <Check size={16} aria-hidden />}
          </button>
        ))}
      </div>
      {method === "key" ? (
        <SavedKeys {...props} />
      ) : linked ? (
        <div className="lc-agent-buttons">
          <p>New sessions use the saved API key.</p>
          <button
            type="button"
            className="lp-button"
            onClick={() =>
              void command({
                action: "useProvider",
                provider: linked,
                enabled: false,
              })
            }
          >
            Switch to {method === "cli" ? "CLI" : "ChatGPT"}
          </button>
        </div>
      ) : (
        <>
          <p
            role="status"
            className="lc-agent-identity"
            data-connected={!pending && connected}
          >
            {pending
              ? "Checking sign-in…"
              : connected
                ? kind === "antigravity"
                  ? "Model access confirmed"
                  : "Connected"
                : signedOut
                  ? "Signed out"
                  : access === "verify"
                    ? "Account verification required. Continue in the CLI."
                    : "Couldn’t verify sign-in. Sign in through the CLI, then refresh."}
          </p>
          {!pending && connected && (
            <dl className="lc-agent-facts">
              <div>
                <dt>Provider</dt>
                <dd>
                  {codex
                    ? "OpenAI"
                    : kind === "claude"
                      ? "Anthropic"
                      : "Google"}
                </dd>
              </div>
              {details?.plan && (
                <div>
                  <dt>Plan</dt>
                  <dd>{details.plan}</dd>
                </div>
              )}
              <div>
                <dt>Auth</dt>
                <dd>
                  {codex
                    ? account === "api_key"
                      ? "API key via CLI"
                      : "ChatGPT login"
                    : agentNames[kind] + " CLI"}
                </dd>
              </div>
              {details?.label && (
                <div>
                  <dt>Account</dt>
                  <dd>{details.label}</dd>
                </div>
              )}
            </dl>
          )}
          <div className="lc-agent-buttons">
            {method === "chatgpt" ? (
              <button
                type="button"
                className="lc-key-action lc-agent-primary"
                disabled={pending || account === "not_found"}
                onClick={() => void command({ action: "login" })}
              >
                {account === "chatgpt"
                  ? "Change account"
                  : "Sign in with ChatGPT"}
              </button>
            ) : connected ? (
              actions
            ) : (
              setup()
            )}
            {codex && !pending && connected && (
              <button
                type="button"
                className="lp-button"
                onClick={() => void command({ action: "logout" })}
              >
                <LogOut size={14} aria-hidden /> Sign out
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
