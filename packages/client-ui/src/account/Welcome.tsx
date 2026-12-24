import { ArrowUpRight, Monitor, Cloud, GitPullRequest, Laptop, LockKeyhole } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { SignInProvider } from "@repo/shared-types";
import { CloudMotion } from "./CloudMotion.js";
import { FcGoogle } from "react-icons/fc";
import { SiGithub } from "react-icons/si";

function Download() {
  return <a className="sign-in__policy" href="https://github.com/Puneet-Pal-Singh/LegionCode/releases" target="_blank" rel="noreferrer">
    Download Desktop <ArrowUpRight size={14} /></a>;
}

export function Welcome({ desktop, busy, error, retry, login, resume, signInOptions }: {
  desktop?: boolean;
  signInOptions?: ReactNode;
  resume?: () => void;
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

            {resume && <button type="button" className="sign-in__provider" disabled={busy} onClick={resume}>
              <LockKeyhole size={20} aria-hidden="true" />
              Continue with saved session
            </button>}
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
            {signInOptions}
            {busy && <p className="sign-in__help" role="status">Waiting for sign-in…</p>}
            {!busy && error && <p className="sign-in__help" role="alert">
              {error} <button className="sign-in__policy" onClick={retry}>Retry</button>
            </p>}
            <Consent />
          </section>
        </div>

        <aside className="sign-in__visual" aria-label="Build with LegionCode">
          <CloudMotion />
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
  const [selected, select] = useState(0);
  const features = [
    { icon: Cloud, label: "Cloud runs", title: "Run while you’re away",
      description: "Start a task in Cloud and close your laptop. Come back to the conversation when you’re ready." },
    { icon: Laptop, label: "Chat handoff", title: "Continue on another device",
      description: "Review the conversation you want to share, then continue in Cloud or a linked local folder." },
    { icon: GitPullRequest, label: "Code review", title: "Review the changes",
      description: "Inspect file changes and follow linked pull requests from your chat." },
  ];
  const feature = features[selected]!;
  if (offline) return <main className="lc-welcome">
    <section>
      <Cloud size={34} strokeWidth={1.5} />
      <h1>You’re offline</h1>
      <p>Keep working locally. Reconnect to check Cloud access.</p>
      <div className="lc-welcome-actions">
        {local && <button onClick={local}><Monitor size={17} />Work locally</button>}
        <button onClick={refresh}>Refresh status</button>
      </div>
      {children}
    </section>
  </main>;
  return <main className="lc-welcome">
    <div className="lc-cloud-preview">
      <nav aria-label="Cloud features">
        <h1>LegionCode Cloud</h1>
        {features.map(({ label, icon: Icon }, index) => (
          <button key={label} type="button" aria-pressed={selected === index} onClick={() => select(index)}>
            <Icon size={17} />{label}
          </button>
        ))}
      </nav>
      <div aria-live="polite">
        <div aria-hidden="true" className="lc-cloud-art">
          <div><feature.icon size={44} strokeWidth={1.4} /><span>{feature.label}</span></div>
        </div>
        <div className="px-6 py-5">
          <h2 className="text-lg font-medium">{feature.title}</h2>
          <p>{feature.description}</p>
        </div>
      </div>
      <div className="lc-cloud-actions">
        {local ? <button onClick={local}>Work locally</button> : <Download />}
        <button onClick={refresh}>Refresh status</button>
        <span>By invitation</span>
        <a href={waitlistUrl} target="_blank" rel="noreferrer">Join the waitlist <ArrowUpRight size={15} /></a>
      </div>
    </div>
    {children}
  </main>;
}


function Consent() {
  return (
            <p className="sign-in__consent">
              You agree to our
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
