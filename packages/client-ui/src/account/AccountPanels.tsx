import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { SettingsFrame } from "../settings/SettingsFrame.js";
import type { SettingsSection } from "../settings/settingsCatalog.js";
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

export function AccountPanel({ section }: { section: SettingsSection }) {
  const account = useAppAccount();
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  if (!account) return null;
  const { user, offline, busy } = account;
  const disabled = busy || pending;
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
      <Row title={label} detail={user.email || user.login}>
        {action("Log out", account.requestLogout, false)}
      </Row>
      {(["github", "google"] as const).map(provider => {
        const name = provider === "github" ? "GitHub" : "Google";
        const linked = user.providers.includes(provider);
        const last = linked && user.providers.length === 1;
        return <Row key={provider} title={name}
          detail={last ? "Only sign-in method. Link another before removing it." : linked ? "Linked for sign-in" : "Available for sign-in"}>
          {linked ? action("Unlink", () => {
            const impact = provider === "github" && connected ? " This also disconnects GitHub repositories." : "";
            if (window.confirm("Unlink " + name + " from " + label + "?" + impact)) return account.remove(provider);
          }, offline || last) : action("Link " + name, () => account.link(provider))}
        </Row>;
      })}
      <p className="lc-settings-note">Linked to a different account? Use the original sign-in or{" "}
        <a href="https://github.com/Puneet-Pal-Singh/LegionCode/issues" target="_blank" rel="noreferrer">request help</a>. Keep personal details private.</p>
    </>}
    {section === "privacy" && <Privacy id={user.id} />}
    {section === "git" && <>
      <Row title="GitHub repositories" detail={connected
        ? "Choose an authorized repository when you add a Cloud project. Local Git uses your existing setup."
        : hasGitHub ? "Connect GitHub to choose a Cloud repository. Your local Git setup stays the same."
        : "Link GitHub first. You can grant repository access separately."}>
        {hasGitHub ? action(connected ? "Reauthorize" : "Connect GitHub", account.connectGit)
          : action("Link GitHub", () => account.link("github"))}
      </Row>
      {connected && <Row title="Disconnect repositories" detail="Keep GitHub sign-in and agent connections.">
        {action("Disconnect", () => {
          if (window.confirm("Disconnect GitHub repositories from " + label + "?")) return account.remove("repositories");
        })}
      </Row>}
    </>}
    {section === "cloud" && <>
      <Row title="Cloud access" detail={offline ? "Offline · Reconnect to check access." : user.cloudAccess
        ? "Invited" : <>Invitation required · <a href={user.waitlistUrl} target="_blank" rel="noreferrer">Join the waitlist</a></>}>
        {action("Refresh status", account.refresh, false)}
      </Row>
      <Row title="Purchase owner" detail={user.email ? label + " · " + user.email : label} />
      <Row title="Plan and machine hours" detail="Plan, balance and top-ups are unavailable." />
      <Row title="Usage history" detail="Machine usage is unavailable. Your agent provider tracks its own quota separately." />
    </>}
    {offline && section !== "cloud" && <p className="lc-settings-note">Offline · Account details may be out of date.</p>}
    {(failure || account.error) && <p className="lc-settings-note" role="alert">{failure || account.error}</p>}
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
