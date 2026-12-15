import { Github, ArrowUpRight, Monitor, Cloud } from "lucide-react";
import type { ReactNode } from "react";
import type { SignInProvider } from "@repo/shared-types";
import { LegionCodeMark } from "../LegionCodeMark.js";

function Download() {
  return <a href="https://github.com/Puneet-Pal-Singh/LegionCode/releases" target="_blank" rel="noreferrer">
    Download Desktop <ArrowUpRight size={14} /></a>;
}

export function Welcome({ desktop, busy, error, retry, login }: {
  desktop?: boolean;
  busy: boolean;
  error?: string | null;
  retry: () => void;
  login: (provider: SignInProvider) => void;
}) {
  return <main className="lc-welcome">
    <section aria-labelledby="welcome-heading">
      <LegionCodeMark className="lc-welcome-mark" />
      <h1 id="welcome-heading">Welcome to LegionCode</h1>
      <p>{desktop ? "Sign in once on this device. Local development is free, with no card or cloud invitation required."
        : "Sign in to manage your account and work in LegionCode Cloud. Cloud access is by invitation."}</p>
      <div className="lc-welcome-actions">
        <button disabled={busy} onClick={() => login("github")}><Github size={19} />Continue with GitHub</button>
        <button disabled={busy} onClick={() => login("google")}><b aria-hidden="true">G</b>Continue with Google</button>
      </div>
      {busy && <p role="status">Waiting for sign-in…</p>}
      {!busy && error && <p role="alert">{error} <button onClick={retry}>Retry</button></p>}
      <small>{desktop ? "Signing in keeps your code and chats on this computer. You choose when to use Cloud."
        : <>Want to work locally for free? <Download /></>}</small>
      <footer><a href="https://legioncode.dev/terms/" target="_blank" rel="noreferrer">Terms of Service</a>
        <span>·</span><a href="https://legioncode.dev/privacy/" target="_blank" rel="noreferrer">Privacy Policy</a></footer>
    </section>
  </main>;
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
