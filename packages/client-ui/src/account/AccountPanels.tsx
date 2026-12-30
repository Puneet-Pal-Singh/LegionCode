import { useState, type ReactNode } from "react";
import { FcGoogle } from "react-icons/fc";
import { SiGithub } from "react-icons/si";
import { createPortal } from "react-dom";
import { SettingsFrame } from "../settings/SettingsFrame.js";
import type { SettingsSection } from "../settings/settingsCatalog.js";
import { AccountAvatar, profileName } from "./AccountIdentity.js";
import { DeleteAccount } from "./DeleteAccount.js";
import { AccountMenu } from "./AccountMenu.js";
import { useAppAccount } from "./AccountProvider.js";

function Row({ title, detail, children }: { title: string; detail: ReactNode; children?: ReactNode }) {
  return <div className="lc-catalog-row">
    <div className="lc-connection-label"><strong>{title}</strong><small>{detail}</small></div>
    {children}
  </div>;
}

function Privacy({ id }: { id: string }) {
  const key = "legioncode.analytics." + id;
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem(key) === "yes"; } catch { return false; }
  });
  const [failed, setFailed] = useState(false);
  return <>
    <Row title="Your account" detail="LegionCode uses your sign-in identity and session to verify access and associate hosted work with your account." />
    <Row title="On this computer" detail="Signing in leaves local projects, chats and agent credentials on this device. Other users of this OS account may still access files and installed tools." />
    <Row title="Cloud work" detail="When you choose Cloud, LegionCode processes the repositories, prompts and files you share there. Agents may send context to their model providers." />
    <Row title="Optional analytics" detail="Allow usage analytics on this device. Collection is currently inactive.">
      <input type="checkbox" aria-label="Optional analytics" checked={enabled} onChange={event => {
        try {
          localStorage.setItem(key, event.target.checked ? "yes" : "no");
          setEnabled(event.target.checked);
          setFailed(false);
        } catch { setFailed(true); }
      }} />
    </Row>
    {failed && <p role="alert">Couldn’t save your choice on this device.</p>}
  </>;
}

export function AccountPanel({ section, onChooseRepository }: { section: SettingsSection; onChooseRepository?: () => void }) {
  const account = useAppAccount();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  if (!account) return null;
  const { user, offline, busy } = account;
  const disabled = busy || pending;
  const name = profileName(user);
  const label = user.name || user.login;
  const connected = user.githubScopes?.some(scope => scope === "repo" || scope === "public_repo");
  const hasGitHub = user.providers.includes("github");

  async function run(action: () => Promise<unknown> | void) {
    setFailure("");
    setPending(true);
    try {
      if (await action() === null) throw new Error();
    } catch {
      setFailure("Couldn’t update your account. Refresh and try again.");
    } finally { setPending(false); }
  }
  const action = (title: string, handler: () => Promise<unknown> | void, blocked = offline) =>
    <button type="button" className="lc-key-action" disabled={disabled || blocked} onClick={() => void run(handler)}>{title}</button>;

  return <>
    {section === "account" && <>
      <section className="lc-preference-group">
        <h3>Profile</h3>
        <div className="lc-preference-rows">
          <div className="lc-preference-row">
            <span>Name</span>
            <div className="lc-account-value">
              <AccountAvatar name={name || "Account"} />
              <bdi>{name || "Not provided"}</bdi>
            </div>
          </div>
          <div className="lc-preference-row">
            <span>Email</span>
            <bdi className="lc-account-value">{user.email || "Not provided"}</bdi>
          </div>
        </div>
      </section>
      <section className="lc-preference-group">
        <h3>Sign-in methods</h3>
        <div className="lc-preference-rows">
          {(["github", "google"] as const).map(provider => {
            const providerName = provider === "github" ? "GitHub" : "Google";
            const Icon = provider === "github" ? SiGithub : FcGoogle;
            const linked = user.providers.includes(provider);
            const last = linked && user.providers.length === 1;
            return <div className="lc-preference-row" key={provider}>
              <div className="lc-account-method">
                <Icon size={18} aria-hidden="true" />
                <div className="lc-preference-copy">
                  <span>{providerName}</span>
                  <p>{last ? "Only sign-in method" : linked ? "Linked" : "Not linked"}</p>
                </div>
              </div>
              {linked ? action("Unlink " + providerName, () => {
                const impact = provider === "github" && connected ? " This also disconnects GitHub repositories." : "";
                if (window.confirm("Unlink " + providerName + " from " + label + "?" + impact)) return account.remove(provider);
              }, offline || last) : action("Link " + providerName, () => account.link(provider))}
            </div>;
          })}
        </div>
      </section>
      <div className="lc-preference-rows">
        <div className="lc-preference-row">
          <span>Log out of this device</span>
          {action("Log out", account.requestLogout, false)}
        </div>
      </div>
      <DeleteAccount key={user.id} disabled={disabled} />
    </>}
    {section === "privacy" && <Privacy id={user.id} />}
    {section === "git" && <>
      <Row title="GitHub repositories" detail={!hasGitHub
        ? "Link GitHub first. You can grant repository access separately."
        : !connected ? "GitHub sign-in is connected. Restore existing access first if you’ve used Cloud before."
        : user.githubScopes?.includes("repo")
          ? "Choose a repository to check access for this Cloud project. Local Git uses your existing setup."
          : "GitHub access is limited to public repositories. Local Git uses your existing setup."}>
        {hasGitHub && onChooseRepository ? action("Choose repository", onChooseRepository)
          : hasGitHub ? null
          : action("Link GitHub", () => account.link("github"))}
      </Row>
      {hasGitHub && <Row title="Restore existing GitHub access"
        detail="Check for repository permissions you already granted to LegionCode. This won’t request new permissions.">
        {action("Restore access", account.restoreGit)}
      </Row>}
      {hasGitHub && (!connected || !user.githubScopes?.includes("repo")) && <Row title="Authorize repositories"
        detail="Only if you need new permissions. GitHub will request read and write access to public and private repositories.">
        {action("Authorize on GitHub", account.connectGit)}
      </Row>}
      {connected && <Row title="Disconnect repositories" detail="Keep GitHub sign-in and agent connections.">
        {action("Disconnect", () => {
          if (window.confirm("Disconnect GitHub repositories from " + label + "?")) return account.remove("repositories");
        })}
      </Row>}
    </>}
    {(section === "account" || section === "cloud") && <section className="lc-preference-group">
      <h3>Cloud access</h3>
      <div className="lc-preference-rows">
        <Row title={label} detail={offline ? "Offline. Reconnect to check access." : user.cloudAccess
          ? "Access granted" : <>Invitation required · <a href={user.waitlistUrl} target="_blank" rel="noreferrer">Join the waitlist</a></>}>
          {action("Refresh status", account.refresh, false)}
        </Row>
      </div>
    </section>}
    {offline && section !== "account" && section !== "cloud" && <p className="lc-settings-note">Offline · Account details may be out of date.</p>}
    {(failure || account.error) && <p className="lc-settings-note" role="alert">
      {failure || account.error}
      {section === "account" && <> Need help?{" "}
        <a href="https://github.com/Puneet-Pal-Singh/LegionCode/issues" target="_blank" rel="noreferrer">Report an issue</a> without sharing personal details.</>}
    </p>}
  </>;
}

export function PendingMenu() {
  const [section, setSection] = useState<SettingsSection>();
  return <>
    <div className="lc-pending-account">
      <AccountMenu openSettings={next => setSection(next === "general" ? "account" : next)} />
    </div>
    {section && createPortal(<SettingsFrame active={section} view={section} onSelect={setSection}
      available={key => ["account", "privacy", "cloud", "git"].includes(key)} onClose={() => setSection(undefined)}>
      <AccountPanel section={section} />
    </SettingsFrame>, document.body)}
  </>;
}
