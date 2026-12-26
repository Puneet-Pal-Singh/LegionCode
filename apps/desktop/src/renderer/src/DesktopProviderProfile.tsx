import { FolderOpen, Plus, X } from "lucide-react";
import { ProviderIcon, SettingsSwitch, type AgentSignInMethod } from "@legioncode/client-ui";
import type { HarnessInstanceStatus } from "@repo/platform-protocol";
import { useEffect, useState, type ReactNode } from "react";
import type {
  DesktopCodexSignInStatus,
  DesktopLocalCodexConnectionResult,
} from "../../shared/desktop-api";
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
import { AgentAuthentication, AgentLink } from "./AgentAuthentication";
import { agentNames } from "../../shared/local-provider-profile";
import type { useDesktopProviderSettings } from "./useDesktopProviderSettings";
import { LocalDefaults } from "./DesktopLocalAgents";
import { LocalProfileModels } from "./LocalProfileModels";
import { changeProfile, useLocalProfile } from "./localProviderProfiles";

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
  initialMethod,
  provider,
  setup,
  arch,
  instance,
  onSaved,
  locked,
  saveProject,
  savedKeyStatus,
  chooseWorkspace,
  actions,
  installationPrompt,
}: {
  kind: CatalogKind;
  initialMethod?: AgentSignInMethod;
  provider: ReturnType<typeof useDesktopProviderSettings>;
  setup: (integration?: string) => ReactNode;
  arch: string;
  instance?: HarnessInstanceStatus;
  onSaved: (instance: HarnessInstanceStatus) => void;
  locked: boolean;
  savedKeyStatus?: ReactNode;
  saveProject?: () => Promise<DesktopLocalCodexConnectionResult>;
  chooseWorkspace?: () => void;
  actions: ReactNode;
  installationPrompt: ReactNode;
}) {
  const instanceId = instance?.instanceId;
  const state = useLocalProfile(kind);
  const [account, setAccount] = useState<
    DesktopCodexSignInStatus["state"] | "checking"
  >("checking");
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
  const simple = kind === "claude" || kind === "antigravity";
  const label = agentNames[kind];

  const checkSignIn =
    codex &&
    !profile?.linked?.length &&
    !installationPrompt &&
    Boolean(prefs) &&
    !state?.loading;
  useEffect(() => {
    if (!checkSignIn) return;
    let current = true;
    setAccount("checking");
    void window.desktop
      .credential({ operation: "codex-sign-in-status" })
      .then((result) => {
        if (!current) return;
        setAccount(
          "codexSignIn" in result ? result.codexSignIn.state : "unavailable",
        );
      })
      .catch(() => {
        if (current) setAccount("unavailable");
      });
    return () => {
      current = false;
    };
  }, [checkSignIn, state?.checkedAt]);

  async function command(action: ProfileCommand) {
    setBusy(true);
    setError("");
    try {
      await changeProfile(kind, action);
      return true;
    } catch (cause) {
      const message =
        cause instanceof Error
          ? cause.message.replace(
              /^Error invoking remote method '[^']+': Error: /,
              "",
            )
          : "";
      setError(
        /^(Select |Choose |Check |Key access |The executable |The installation |The system credential |Save the key |Enter a |Enter an |Use the |Unlink |Clear )[^\r\n]{1,150}\.$/.test(
          message,
        )
          ? message
          : "Couldn’t complete this action. Check the installation and refresh.",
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
        setError(
          "Your Codex account changed. Sign in with ChatGPT and try again.",
        );
      } else {
        setError(
          result.state === "workspace_changed"
            ? "The project changed. Reopen settings to connect it."
            : "Could not connect this project. Try again.",
        );
      }
    } catch {
      setError(
        "Could not confirm the connection. Refresh before trying again.",
      );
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
  const missing =
    Boolean(installationPrompt) && (kind !== "opencode" || !prefs.serverUrl);
  const paths = (
    <>
      <section className="lp-section">
        <h4>{label} executable</h4>
        <p className="lp-description">
          {prefs.binary ? "Custom installation" : "Default installation"} · Used
          for new local CLI sessions.
        </p>
        <div className="lp-path-row">
          <code>
            {profile.binaryPath ?? (prefs.binary || "No executable found")}
          </code>
          <button
            type="button"
            className="lp-button"
            aria-label={`Choose ${label} executable`}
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
      {profile.config && (
        <section className="lp-config">
          <div>
            <h4>{label} configuration</h4>
            <code>{profile.config.path}</code>
          </div>

          {profile.config.state === "available" && (
            <button
              type="button"
              className="lp-button"
              onClick={() => void command({ action: "revealConfig" })}
            >
              <FolderOpen size={14} aria-hidden />
              Show in Finder
            </button>
          )}
          {profile.config.state !== "available" && (
            <p role="status" className="lp-description">
              {profile.config.state === "missing"
                ? "No configuration file yet. After creating it, refresh to show it in Finder."
                : "Check the file permissions, then refresh."}
            </p>
          )}
        </section>
      )}
    </>
  );
  const models = (
    <LocalProfileModels
      prefs={prefs}
      catalog={rows}
      save={save}
      error={catalog?.error}
    />
  );
  return (
    <div className="local-provider-profile">
      <fieldset disabled={busy}>
        {missing ? (
          installationPrompt
        ) : (
          <>
            {kind !== "codex" && (
              <div className="lc-agent-method lc-agent-heading">
                <div className="lc-agent-brand">
                  <ProviderIcon providerId={kind} />
                  <h3>{label}</h3>
                </div>
                <div className="lc-agent-buttons">
                  {kind === "opencode" && actions}
                  <AgentLink kind={kind} />
                </div>
              </div>
            )}
            <AgentAuthentication
              initialMethod={initialMethod}
              kind={kind}
              provider={provider}
              setup={setup}
              account={account}
              state={state}
              profile={profile}
              actions={actions}
              command={command}
            />
            {kind === "claude" && (
              <Row label="Use Claude Code with Chrome"
                hint="Allow new Claude Code sessions to control Chrome. Requires the Claude in Chrome extension.">
                <SettingsSwitch
                  label="Use Claude Code with Chrome"
                  checked={prefs.chrome === true}
                  onCheckedChange={(chrome) => void save({ chrome })}
                />
              </Row>
            )}
            {kind === "opencode" && models}
            {savedKeyStatus && (
              <Row label="OpenAI API key" hint="Saved on this device. Agent access is checked separately.">
                {savedKeyStatus}
              </Row>
            )}
            {instance && (
              <Row label="Project connection">
                <span role="status">
                  {instance.reason ??
                    (instance.state === "ready"
                      ? "Connected"
                      : "Saved · " + instance.state.replaceAll("_", " "))}
                </span>
              </Row>
            )}
            {codex &&
              !profile.linked?.length &&
              account === "chatgpt" &&
              !instance &&
              (saveProject || chooseWorkspace) && (
                <Row
                  label="Project access"
                  hint={
                    saveProject
                      ? "Use this ChatGPT account for the current project."
                      : "Open a local Git project to connect this account."
                  }
                >
                  <button
                    type="button"
                    className="lp-button"
                    disabled={locked || state.loading}
                    onClick={saveProject ? connectProject : chooseWorkspace}
                  >
                    {saveProject ? "Connect to project" : "Open folder"}
                  </button>
                </Row>
              )}
            {codex && paths}
          </>
        )}
        {(error || state.error) && (
          <p role="alert" className="lp-feedback">
            {error || state.error}
          </p>
        )}
        <details
          key={missing ? "installation" : "advanced"}
          className="lc-agent-disclosure"
        >
          <summary>
            {missing ? "Use an existing installation" : "Advanced"}
          </summary>
          {!missing && (
            <div className="lc-agent-method">
              <span className="lc-agent-version">
                {catalog?.version
                  ? "Installed " + catalog.version
                  : state.loading
                    ? "Checking version…"
                    : "Version unavailable"}
              </span>
              <div className="lc-agent-buttons">
                {codex && <AgentLink kind={kind} />}
                {profile.binaryPath && (
                  <button
                    className="lc-agent-docs"
                    type="button"
                    onClick={() => void command({ action: "revealBinary" })}
                  >
                    <FolderOpen size={15} aria-hidden /> Show executable in
                    Finder
                  </button>
                )}
              </div>
            </div>
          )}
          {!simple && !missing && (
            <Row label="Show in composer">
              <SettingsSwitch
                label="Show in composer"
                checked={prefs.enabled}
                onCheckedChange={(enabled) => void save({ enabled })}
              />
            </Row>
          )}
          {simple && !missing && <LocalDefaults key={kind} kind={kind} />}
          {(!codex || missing) && paths}
          {!simple && (
            <>
              {codex && !missing && models}
              <Row label="Display name">
                <Field
                  label="Display name"
                  value={prefs.label}
                  save={(label) => save({ label })}
                />
              </Row>
              <Row
                label="Usage access"
                hint={
                  codex
                    ? "Read local Codex session activity."
                    : "Read local usage activity and OpenCode Go limits."
                }
              >
                <SettingsSwitch
                  label="Usage access"
                  checked={prefs.usageAccess}
                  onCheckedChange={(usageAccess) => void save({ usageAccess })}
                />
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
              <section className="lp-section">
                <h4>Runtime</h4>
                <Row label="Device">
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
                            const r =
                              await window.desktop.prepareCodexRuntime();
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
                      hint="{label} configuration and account directory."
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
                    <Row
                      label="Server password"
                      hint="Encrypted on this computer."
                    >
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
                        {password && (
                          <button className="lp-button">Save</button>
                        )}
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
                <h4>Environment variables</h4>
                <Row
                  label="Variables"
                  hint={
                    kind === "opencode" && profile.linked?.length
                      ? "Discovery uses linked keys. These variables are paused until you unlink all keys."
                      : "Model discovery accepts uppercase provider names ending in _API_KEY, _API_TOKEN or _BASE_URL."
                  }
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
                  <Row
                    key={key}
                    label={key}
                    hint={
                      discoveryVariablePattern.test(key)
                        ? undefined
                        : "Unused by model discovery"
                    }
                  >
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
                      if (
                        await command({ action: "setVariable", name, value })
                      ) {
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
            </>
          )}
        </details>
      </fieldset>
    </div>
  );
}
