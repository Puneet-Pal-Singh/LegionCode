import { FolderOpen, Plus, X } from "lucide-react";
import { SettingsSwitch } from "@legioncode/client-ui";
import type { HarnessInstanceStatus } from "@repo/platform-protocol";
import { useEffect, useState, type ReactNode } from "react";
import type { DesktopCodexSignInStatus, DesktopLocalCodexConnectionResult } from "../../shared/desktop-api";
import { discoveryVariablePattern } from "../../shared/local-provider-profile";
import type {
  CatalogKind,
  ProfileCommand,
  LocalProfilePreferences,
} from "../../shared/local-provider-profile";
import {
  codexPinnedRuntimePlatforms,
  codexPinnedRuntimeVersion,
} from "@repo/harness-codex/settings";
import { LocalProfileModels } from "./LocalProfileModels";
import {
  changeProfile,
  useLocalProfile,
} from "./localProviderProfiles";

function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="lp-row">
      <div>
        <span>{label}</span>
        {hint && <p>{hint}</p>}
      </div>
      <div className="lp-control">{children}</div>
    </div>
  );
}
function Field({
  label,
  value,
  placeholder,
  save,
}: {
  label: string;
  value: string;
  placeholder?: string;
  save(value: string): Promise<boolean>;
}) {
  return (
    <input
      key={value}
      aria-label={label}
      defaultValue={value}
      placeholder={placeholder}
      maxLength={4096}
      onBlur={async (e) => {
        const input = e.currentTarget;
        const next = input.value.trim();
        if (next === value || !(await save(next))) input.value = value;
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          e.currentTarget.value = value;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export function DesktopProviderProfile({
  kind,
  arch,
  instance,
  onSaved, locked, saveProject, chooseWorkspace,
  actions,
  installationPrompt,
}: {
  kind: CatalogKind;
  arch: string;
  instance?: HarnessInstanceStatus;
  onSaved: (instance: HarnessInstanceStatus) => void;
  locked: boolean;
  saveProject?: () => Promise<DesktopLocalCodexConnectionResult>;
  chooseWorkspace?: () => void;
  actions: ReactNode;
  installationPrompt: ReactNode;
}) {
  const instanceId = instance?.instanceId;
  const state = useLocalProfile(kind);
  const [account, setAccount] = useState<DesktopCodexSignInStatus["state"] | "checking">("checking");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [preparation, setPreparation] = useState("");
  const [showVariable, setShowVariable] = useState(false);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const [password, setPassword] = useState("");
  const profile = state?.profile;
  const prefs = profile?.prefs;
  const catalog = state?.catalog;
  const codex = kind === "codex";

  useEffect(() => {
    if (!codex || !prefs || state?.loading) return;
    let current = true;
    setAccount("checking");
    void window.desktop
      .credential({ operation: "codex-sign-in-status" })
      .then((result) => {
        if (!current) return;
        setAccount("codexSignIn" in result ? result.codexSignIn.state : "unavailable");
      })
      .catch(() => {
        if (current) setAccount("unavailable");
      });
    return () => {
      current = false;
    };
  }, [codex, prefs, state?.loading, state?.checkedAt]);

  async function command(action: ProfileCommand) {
    setBusy(true);
    setError("");
    try {
      await changeProfile(kind, action);
      return true;
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message.replace(
              /^Error invoking remote method '[^']+': Error: /,
              "",
            )
          : "Could not save these settings.",
      );
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function connectProject() {
    if (!saveProject || account !== "chatgpt" || busy || locked) return;
    setBusy(true);
    setError("");
    try {
      const result = await saveProject();
      if (result.state === "saved") onSaved(result.instance);
      else if (result.state === "sign_in_required") {
        setAccount(result.signIn.state);
        setError("Your Codex account changed. Sign in with ChatGPT and try again.");
      } else {
        setError(result.state === "workspace_changed"
          ? "The project changed. Reopen settings to connect it."
          : "Could not connect this project. Try again.");
      }
    } catch {
      setError("Could not confirm the connection. Refresh before trying again.");
    } finally {
      setBusy(false);
    }
  }

  const save = (changes: Partial<LocalProfilePreferences>) =>
    command({ action: "update", changes });
  if (!profile || !prefs)
    return (
      <p className="p-5 text-sm text-zinc-400">
        {state?.error || "Reading local settings…"}
      </p>
    );
  const rows = catalog?.models ?? [];
  const signInLabel = {
    checking: "Checking sign-in…",
    chatgpt: "Signed in with ChatGPT",
    api_key: "Signed in with an API key",
    signed_out: "Signed out",
    not_found: "CLI not found",
    unavailable: "Sign-in unavailable",
  }[account];
  const signedIn = account === "chatgpt" || account === "api_key";
  const missing = Boolean(installationPrompt) && (codex || !prefs.serverUrl);
  const connected = !missing && (codex ? signedIn : Boolean(catalog && !catalog.error));
  const accountLabel = connected && catalog?.account?.label;
  const summary = missing ? "CLI not detected. Install it or choose an executable in Advanced."
    : codex ? signInLabel : state.error || catalog?.error ? "Model discovery unavailable"
    : catalog ? "Connected" : "Checking connection…";
  return (
    <div className="local-provider-profile">
      <fieldset disabled={busy}>
        {missing ? installationPrompt : <>
        <div className="lc-agent-method">
          <div>
            <h3 className="lc-agent-identity" data-connected={connected}>
              {accountLabel || (codex ? "Codex CLI" : "OpenCode")}
            </h3>
            <p role="status">
              {summary}
              {connected && catalog?.account?.plan && ` · ${catalog.account.plan}`}
              {catalog?.version && ` · v${catalog.version}`}
              {instance && (instance.state === "ready" ? " · Saved for this project" : ` · ${instance.reason ?? "Check project connection"}`)}
            </p>
          </div>
          {!missing && codex && (
            <div className="flex flex-wrap gap-2">
              {account !== "checking" && (
                <button type="button" className="lp-button"
                  disabled={state.loading}
                  onClick={() => void command({ action: "login" })}>
                  {signedIn ? "Change account" : "Sign in with ChatGPT"}
                </button>
              )}
              {signedIn && (
                <button type="button" className="lp-button" disabled={state.loading}
                  onClick={() => void command({ action: "logout" })}>Sign out</button>
              )}
            </div>
          )}
        </div>
        {codex && !missing && account === "chatgpt" && !instance && (saveProject || chooseWorkspace) && (
          <Row label="Project access" hint={saveProject ? "Use this ChatGPT account for the current project." : "Open a local Git project to connect this account."}>
            <button type="button" className="lp-button" disabled={locked || state.loading}
              onClick={saveProject ? connectProject : chooseWorkspace}>
              {saveProject ? "Connect to project" : "Open folder"}
            </button>
          </Row>
        )}
        <Row label="Show in composer">
          <SettingsSwitch label="Show in composer" checked={prefs.enabled}
            onCheckedChange={enabled => void save({ enabled })} />
        </Row>
        <Row
          label="Usage access"
          hint={
            codex
              ? "Read local Codex session activity."
              : "Read local usage activity and OpenCode Go limits."
          }
        >
          <SettingsSwitch label="Usage access" checked={prefs.usageAccess}
            onCheckedChange={usageAccess => void save({ usageAccess })} />
        </Row>
        {prefs.usageAccess && (
          <Row label="Last activity">
            <span>
              {profile.lastActivity
                ? new Date(profile.lastActivity).toLocaleString()
                : "No recorded activity"}
            </span>
          </Row>
        )}
        {prefs.usageAccess && profile.sessions !== undefined && (
          <Row label="Recorded sessions">
            <span>{profile.sessions.toLocaleString()}</span>
          </Row>
        )}
        {!codex && prefs.usageAccess && (
          <Row label="OpenCode Go limits">
            <span>
              {catalog?.usage?.length
                ? catalog.usage
                    .map((m) => `${m.label} ${m.percent}%`)
                    .join(" · ")
                : "No limits reported"}
            </span>
          </Row>
        )}
        <LocalProfileModels prefs={prefs} catalog={rows} save={save} error={catalog?.error} />
        </>}
        {(error || state.error) && <p role="alert" className="lp-feedback">{error || state.error}</p>}
        <details className="lc-agent-disclosure">
          <summary>{missing ? "Use an existing installation" : "Advanced"}</summary>
          {actions}
          <Row label="Display name">
            <Field
              label="Display name"
              value={prefs.label}
              save={(label) => save({ label })}
            />
          </Row>
          <section className="lp-section">
            <h4>{codex ? "Codex executable" : "OpenCode executable"}</h4>
            <p className="lp-description">
              {prefs.binary ? "Custom installation" : "Default installation"} ·{" "}
              {codex
                ? "Used for local sign-in and model discovery."
                : "Used for model discovery."}
            </p>
            <div className="lp-path-row">
              <code>
                {profile.binaryPath ?? (prefs.binary || "No executable found")}
              </code>
              <button
                type="button"
                className="lp-button"
                aria-label={`Choose ${codex ? "Codex" : "OpenCode"} executable`}
                onClick={() => void command({ action: "chooseBinary" })}
              >
                <FolderOpen size={14} aria-hidden />
                Choose…
              </button>
              {prefs.binary && (
                <button
                  type="button"
                  className="lp-button"
                  onClick={() => save({ binary: "" })}
                >
                  Use default
                </button>
              )}
            </div>
          </section>
          {codex && profile.config && (
            <section className="lp-section">
              <h4>Codex configuration</h4>
              <div className="lp-path-row">
                <code>{profile.config.path}</code>
                {profile.config.state === "available" && (
                  <button
                    type="button"
                    className="lp-button"
                    onClick={() => void command({ action: "revealCodexConfig" })}
                  >
                    <FolderOpen size={14} aria-hidden />
                    Show in Finder
                  </button>
                )}
              </div>
              {profile.config.state !== "available" && (
                <p role="status" className="lp-description">
                  {profile.config.state === "missing"
                    ? "No configuration file yet. After creating it, refresh to show it in Finder."
                    : "Check file permissions and the home paths below, then refresh."}
                </p>
              )}
            </section>
          )}
          <section className="lp-section">
            <h4>Runtime</h4>
            <Row label="Environment" hint="Computer that runs this CLI.">
              <span>{profile.device}</span>
            </Row>
            {codex && (
              <Row
                label="Managed runtime"
                hint={`Prepare v${codexPinnedRuntimeVersion} for managed runs. Your local CLI stays separate.`}
              >
                <span>{preparation}</span>
                {codexPinnedRuntimePlatforms.includes(`darwin-${arch}`) && (
                  <button
                    type="button"
                    className="lp-button"
                    onClick={async () => {
                      setBusy(true);
                      try {
                        const r = await window.desktop.prepareCodexRuntime();
                        setPreparation(
                          "version" in r ? "Verified" : "Unavailable",
                        );
                      } catch {
                        setPreparation("Could not prepare runtime");
                      } finally {
                        setBusy(false);
                      }
                    }}
                  >
                    Prepare
                  </button>
                )}
              </Row>
            )}
            {codex ? (
              <>
                <Row
                  label="CODEX_HOME path"
                  hint="Codex configuration and account directory."
                >
                  <Field
                    label="CODEX_HOME path"
                    value={prefs.home}
                    placeholder="~/.codex"
                    save={(home) => save({ home })}
                  />
                </Row>
                <Row
                  label="Shadow home path"
                  hint="Keep account credentials private while sharing configuration and sessions."
                >
                  <Field
                    label="Shadow home path"
                    value={prefs.shadow}
                    placeholder="Use CODEX_HOME"
                    save={(shadow) => save({ shadow })}
                  />
                </Row>
                <Row
                  label="Launch arguments"
                  hint="Flags for model discovery, such as --strict-config."
                >
                  <Field
                    label="Launch arguments"
                    value={prefs.args}
                    placeholder="Use defaults"
                    save={(args) => save({ args })}
                  />
                </Row>
              </>
            ) : (
              <>
                <Row
                  label="Server URL"
                  hint="Leave blank to start a private OpenCode server for discovery."
                >
                  <Field
                    label="Server URL"
                    value={prefs.serverUrl}
                    placeholder="http://127.0.0.1:4096"
                    save={(serverUrl) => save({ serverUrl })}
                  />
                </Row>
                <Row label="Server password" hint="Encrypted on this computer.">
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      if (
                        await command({
                          action: "setPassword",
                          value: password,
                        })
                      )
                        setPassword("");
                    }}
                  >
                    <input
                      aria-label="Server password"
                      autoComplete="new-password"
                      type="password"
                      value={password}
                      placeholder={
                        profile.passwordSet ? "Password saved" : "Not set"
                      }
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    {password && <button className="lp-button">Save</button>}
                  </form>
                  {profile.passwordSet && (
                    <button
                      aria-label="Clear server password"
                      onClick={() =>
                        void command({ action: "setPassword", value: "" })
                      }
                    >
                      <X size={14} />
                    </button>
                  )}
                </Row>
              </>
            )}
            {instanceId && (
              <Row label="Instance ID">
                <code>{instanceId}</code>
              </Row>
            )}
          </section>
          <section className="lp-section">
            <h4>Environment</h4>
            <Row
              label="Variables"
              hint="Model discovery accepts uppercase provider names ending in _API_KEY, _API_TOKEN or _BASE_URL."
            >
              <button
                type="button"
                className="lp-button"
                onClick={() => setShowVariable(!showVariable)}
              >
                <Plus size={14} />
                Add variable
              </button>
            </Row>
            {profile.variables.map((key) => (
              <Row key={key} label={key} hint={discoveryVariablePattern.test(key) ? undefined : "Unused by model discovery"}>
                <span>••••••</span>
                <button
                  type="button"
                  aria-label={`Remove ${key}`}
                  onClick={() =>
                    void command({ action: "removeVariable", name: key })
                  }
                >
                  <X size={14} />
                </button>
              </Row>
            ))}
            {showVariable && (
              <form
                className="lp-toolbar"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (await command({ action: "setVariable", name, value })) {
                    setValue("");
                    setName("");
                    setShowVariable(false);
                  }
                }}
              >
                <input
                  aria-label="Variable name"
                  required
                  pattern={discoveryVariablePattern.source}
                  title="Use a provider name followed by _API_KEY, _API_TOKEN or _BASE_URL"
                  maxLength={128}
                  placeholder="PROVIDER_API_KEY"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <input
                  aria-label="Variable value"
                  required
                  type="password"
                  autoComplete="off"
                  placeholder="Value"
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
                <button className="lp-button">Save variable</button>
              </form>
            )}
          </section>
        </details>
      </fieldset>
    </div>
  );
}
