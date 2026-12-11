import { Plus, RefreshCw, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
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
  refreshProfile,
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
  save(value: string): void;
}) {
  return (
    <input
      key={value}
      aria-label={label}
      defaultValue={value}
      placeholder={placeholder}
      maxLength={4096}
      onBlur={(e) => {
        const next = e.currentTarget.value.trim();
        if (next !== value) save(next);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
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
  instanceId,
}: {
  kind: CatalogKind;
  arch: string;
  instanceId?: string;
}) {
  const state = useLocalProfile(kind);
  const [account, setAccount] = useState("Checking sign-in…");
  const [revision, setRevision] = useState(0);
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
    if (!codex) return;
    let current = true;
    setAccount("Checking sign-in…");
    void window.desktop
      .credential({ operation: "codex-sign-in-status" })
      .then((result) => {
        if (!current) return;
        const status =
          "codexSignIn" in result ? result.codexSignIn.state : "unavailable";
        setAccount(
          {
            chatgpt: "Signed in with ChatGPT",
            api_key: "Signed in with an API key",
            signed_out: "Signed out",
            not_found: "CLI not found",
            unavailable: "Sign-in unavailable",
          }[status],
        );
      })
      .catch(() => {
        if (current) setAccount("Sign-in unavailable");
      });
    return () => {
      current = false;
    };
  }, [codex, revision, prefs?.home, prefs?.shadow, prefs?.binary]);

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
  const save = (changes: Partial<LocalProfilePreferences>) => {
    void command({ action: "update", changes });
  };
  if (!profile || !prefs)
    return (
      <p className="p-5 text-sm text-zinc-400">
        {state?.error || "Reading local settings…"}
      </p>
    );
  const rows = catalog?.models ?? [];
  const signInLabel =
    catalog?.account && account === "Checking sign-in…"
      ? "Signed in with ChatGPT"
      : account;
  const signedIn = account.startsWith("Signed in") || Boolean(catalog?.account);
  return (
    <div className="local-provider-profile">
      <div className="lp-status">
        <div>
          <h4>Status</h4>
          <p role="status">
            {!prefs.enabled
              ? "Disabled"
              : codex
                ? catalog?.account?.plan
                  ? `${signInLabel} · ${catalog.account.plan}`
                  : signInLabel
                : catalog?.error
                  ? "Catalog unavailable"
                  : catalog
                    ? (catalog.account?.label ?? "CLI connected")
                    : "Reading catalog…"}
            {catalog?.version && ` · v${catalog.version}`}
            {catalog && !catalog.error && ` · ${rows.length} models`}
          </p>
        </div>
        <button
          className="lp-button"
          aria-label="Refresh account and models"
          disabled={state.loading || busy}
          onClick={() => {
            void refreshProfile(kind, true);
            setRevision((v) => v + 1);
          }}
        >
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>
      {catalog?.error && (
        <p role="alert" className="lp-feedback">
          {catalog.error}
        </p>
      )}
      {error && (
        <p role="alert" className="lp-feedback">
          {error}
        </p>
      )}
      <fieldset disabled={busy}>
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
          <button
            type="button"
            role="switch"
            className="lp-switch"
            aria-label="Usage access"
            aria-checked={prefs.usageAccess}
            onClick={() => save({ usageAccess: !prefs.usageAccess })}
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
        {codex && (
          <section className="lp-section">
            <h4>Setup</h4>
            <Row label="Environment" hint="Computer that runs this CLI.">
              <span>{profile.device}</span>
            </Row>
            <Row
              label="Managed runtime"
              hint={`LegionCode runtime v${codexPinnedRuntimeVersion}`}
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
            <Row label="Account" hint={catalog?.account?.label ?? account}>
              <button
                type="button"
                className="lp-button"
                onClick={async () => {
                  await command({ action: "login" });
                  setRevision((n) => n + 1);
                }}
              >
                {signedIn ? "Change account" : "Sign in"}
              </button>
              {signedIn && (
                <button
                  type="button"
                  className="lp-button"
                  onClick={async () => {
                    await command({ action: "logout" });
                    setRevision((n) => n + 1);
                  }}
                >
                  Sign out
                </button>
              )}
            </Row>
          </section>
        )}
        <section className="lp-section">
          <h4>Runtime</h4>
          <Row
            label="Binary path"
            hint="Executable used for local CLI discovery."
          >
            <button
              type="button"
              className="lp-path"
              title={prefs.binary || kind}
              onClick={() => void command({ action: "chooseBinary" })}
            >
              {prefs.binary || kind}
            </button>
            {prefs.binary && (
              <button
                type="button"
                aria-label="Restore default binary"
                onClick={() => save({ binary: "" })}
              >
                <X size={14} />
              </button>
            )}
          </Row>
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
                hint="App-server flags, such as --strict-config."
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
                      await command({ action: "setPassword", value: password })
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
            hint="Provider credentials and endpoints for this profile."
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
            <Row key={key} label={key}>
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
                pattern="[A-Za-z_][A-Za-z0-9_]*"
                placeholder="VARIABLE_NAME"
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
        <LocalProfileModels prefs={prefs} catalog={rows} save={save} />
      </fieldset>
    </div>
  );
}
