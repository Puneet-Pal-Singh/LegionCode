import { CloudAccount } from "@legioncode/client-ui";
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
  return <CloudAccount status={status} busy={busy} checking={checking} signedIn={signedIn} error={error}
    description={(snapshot?.target === "development" ? "Development server · " : "") + "Local projects and API keys stay on this computer."}
    signOutFailed={signOutFailed} refresh={() => void refresh()}
    toggle={() => void perform(signedIn || signOutFailed ? "disconnect" : "connect")}
    reauthorize={() => void perform("reauthorize")} onOpenCloud={onOpenCloud} />;
}
