import { Github } from "lucide-react";

export function CloudAccount({ signedIn, status, busy, checking, description, error,
  toggle, refresh, reauthorize, signOutFailed, onOpenCloud }: {
  signedIn: boolean;
  status: string;
  description: string;
  busy: boolean;
  checking: boolean;
  error?: string | null;
  signOutFailed?: boolean;
  toggle: () => void;
  refresh: () => void;
  reauthorize: () => void;
  onOpenCloud?: () => void;
}) {
  return <section className="lc-preference-group lc-cloud-account">
    <h3>LegionCode Cloud</h3>
    <div className="lc-preference-rows">
      <div className="lc-catalog-row">
        <Github size={20} aria-hidden="true" />
        <div className="lc-connection-label"><strong role="status">{status}</strong>
          <small>{description}</small>
        </div>
        <button type="button" className="lc-key-action" disabled={busy} onClick={refresh}>Refresh status</button>
        <button type="button" className="lc-key-action" disabled={checking}
          onClick={toggle}>
          {signOutFailed ? "Retry sign out" : signedIn ? "Sign out" : "Sign in"}
        </button>
      </div>
      {signedIn && <div className="lc-catalog-row">
        <div className="lc-connection-label"><strong>GitHub access</strong>
          <small>Renew access if a repository is missing or permissions have changed.</small></div>
        <button type="button" className="lc-key-action" disabled={busy} onClick={reauthorize}>Reauthorize</button>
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
