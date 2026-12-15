import { ArrowUpRight, Monitor, Cloud } from "lucide-react";
import type { ReactNode } from "react";
import type { SignInProvider } from "@repo/shared-types";
import { FcGoogle } from "react-icons/fc";
import { SiGithub } from "react-icons/si";

function Download() {
  return <a className="sign-in__policy" href="https://github.com/Puneet-Pal-Singh/LegionCode/releases" target="_blank" rel="noreferrer">
    Download Desktop <ArrowUpRight size={14} /></a>;
}

export function Welcome({ desktop, busy, error, retry, login }: {
  desktop?: boolean;
  busy: boolean;
  error?: string | null;
  retry: () => void;
  login: (provider: SignInProvider) => void;
}) {
  return (
    <main className="sign-in">
      <div className="sign-in__layout">
        <div className="sign-in__entry">
          <div className="sign-in__wordmark" role="img" aria-label="LegionCode">
            <span aria-hidden="true">
              Legion<span className="sign-in__wordmark-muted">Code</span>
            </span>
          </div>

          <section className="sign-in__content" aria-labelledby="sign-in-title">
            <h1 id="sign-in-title" className="sign-in__title">
              {desktop ? "Welcome to LegionCode" : "Sign in to LegionCode"}
            </h1>

            <button
              type="button"
              disabled={busy}
              onClick={() => login("github")}
              className="sign-in__provider"
            >
              <SiGithub size={20} aria-hidden="true" />
              Continue with GitHub
            </button>
            <button type="button" className="sign-in__provider" disabled={busy} onClick={() => login("google")}>
              <FcGoogle size={20} aria-hidden="true" />
              Continue with Google
            </button>
            {busy && <p className="sign-in__help" role="status">Waiting for sign-in…</p>}
            {!busy && error && <p className="sign-in__help" role="alert">
              {error} <button className="sign-in__policy" onClick={retry}>Retry</button>
            </p>}
            <Consent />
          </section>
        </div>

        <aside className="sign-in__visual" aria-label="Build with LegionCode">
          <div className="sign-in__artwork" aria-hidden="true" />
          <p className="sign-in__tagline">
            Brainstorm in Chat. <br />
            Build in Cloud.
          </p>
        </aside>
      </div>
    </main>
  );
}

export function CloudPending({ local, offline, refresh, children, waitlistUrl }: {
  local?: () => void; offline?: boolean; refresh: () => void; children: ReactNode; waitlistUrl: string;
}) {
  return <main className="lc-welcome">
    <section>
      <Cloud size={34} strokeWidth={1.5} />
      <h1>{offline ? "You’re offline" : "Cloud access is by invitation"}</h1>
      <p>{offline ? "Keep working locally. Reconnect to check cloud access and usage."
        : "You’re signed in. Join the waitlist or refresh your status if you’ve received an invitation."}</p>
      <div className="lc-welcome-actions">
        {local ? <button onClick={local}><Monitor size={17} />Work locally</button> : <Download />}
        {!offline && <a href={waitlistUrl} target="_blank" rel="noreferrer">Join the waitlist <ArrowUpRight size={14} /></a>}
        <button onClick={refresh}>Refresh status</button>
      </div>
      {children}
    </section>
  </main>;
}


function Consent() {
  return (
            <p className="sign-in__consent">
              By continuing, you agree to our
              {" "}
              <a
                className="sign-in__policy"
                href="https://legioncode.dev/terms/"
                target="_blank"
                rel="noopener noreferrer"
              >
                Terms of Service
              </a>{" "}
              and{" "}
              <a
                className="sign-in__policy"
                href="https://legioncode.dev/privacy/"
                target="_blank"
                rel="noopener noreferrer"
              >
                Privacy Policy
              </a>
            </p>
  );
}

export function BrowserSignIn({ provider, reopen, back }: {
  provider: SignInProvider; reopen(): void; back(): void;
}) {
  return <main className="sign-in sign-in__waiting">
    <section>
      <div className="sign-in__wordmark">Legion<span className="sign-in__wordmark-muted">Code</span></div>
      <h1>Continue in your browser</h1>
      <p>Sign in with {provider === "github" ? "GitHub" : "Google"}, then come back here.</p>
      <button className="sign-in__reopen" onClick={reopen}>Open browser again</button>
      <button onClick={back}>Back</button>
    </section>
    <Consent />
  </main>;
}
