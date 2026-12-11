import { GitHubIcon } from "@legioncode/client-ui";
import { useDesktopHostedAccount, type DesktopHostedAccountControls } from "./useDesktopHostedAccount";

interface AccountProps {
  controls?: DesktopHostedAccountControls;
  onOpenCloud?: () => void;
}

/** The desktop host owns the account shared between workspace views. */
export function DesktopHostedAccount({ controls, onOpenCloud }: AccountProps) {
  return controls
    ? <HostedAccountView {...controls} onOpenCloud={onOpenCloud} />
    : <OwnedHostedAccount onOpenCloud={onOpenCloud} />;
}

function OwnedHostedAccount({ onOpenCloud }: Pick<AccountProps, "onOpenCloud">) {
  return <HostedAccountView {...useDesktopHostedAccount()} onOpenCloud={onOpenCloud} />;
}

function HostedAccountView({ snapshot, busy, error, perform, refresh, onOpenCloud }:
  DesktopHostedAccountControls & Pick<AccountProps, "onOpenCloud">) {
  const signedIn = snapshot?.state === "signed_in";
  const signOutFailed = snapshot?.state === "sign_out_failed";
  const checking = busy || snapshot?.state === "connecting";
  const status = checking ? "Checking account…"
    : signedIn ? snapshot.account?.login ? "Signed in as " + snapshot.account.login : "Signed in"
    : signOutFailed ? "Sign-out could not be confirmed. Retry to revoke the hosted session."
    : snapshot?.state === "unavailable" ? "Cloud is unavailable."
    : "Sign in with GitHub to access cloud workspaces.";
  return <section className="lc-preference-group lc-cloud-account">
    <h3>LegionCode Cloud</h3>
    <div className="lc-preference-rows">
      <div className="lc-catalog-row">
        <GitHubIcon size={20} aria-hidden="true" />
        <div className="lc-connection-label"><strong role="status">{status}</strong>
          <small>{snapshot?.target === "development" ? "Development server · " : ""}Local projects and API keys stay on this computer.</small>
        </div>
        <button type="button" className="lc-key-action" disabled={busy} onClick={() => void refresh()}>Refresh status</button>
        <button type="button" className="lc-key-action" disabled={checking}
          onClick={() => void perform(signedIn || signOutFailed ? "disconnect" : "connect")}>
          {signOutFailed ? "Retry sign out" : signedIn ? "Sign out" : "Sign in"}
        </button>
      </div>
      {signedIn && <div className="lc-catalog-row">
        <div className="lc-connection-label"><strong>GitHub access</strong>
          <small>Renew access if a repository is missing or permissions have changed.</small></div>
        <button type="button" className="lc-key-action" disabled={busy} onClick={() => void perform("reauthorize")}>Reauthorize</button>
      </div>}
      {onOpenCloud && <div className="lc-catalog-row">
        <div className="lc-connection-label"><strong>Cloud workspaces</strong>
          <small>Switch to cloud tasks and manage the selected workspace’s providers and agents.</small></div>
        <button type="button" className="lc-key-action" disabled={checking} onClick={onOpenCloud}>Open Cloud</button>
      </div>}
      {error && <p role="alert" className="lc-catalog-row text-red-300">{error}</p>}
    </div>
  </section>;
}
