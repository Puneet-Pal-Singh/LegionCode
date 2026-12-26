import { lazy, Suspense, useEffect, useState } from "react";
import { createHostedDesktopClient } from "./createHostedDesktopClient";
import { AccountProvider, ThreadSidebarSession, PendingMenu, BrowserSignIn, Welcome, CloudPending, ClientShellLoading, readDevicePreferences, updateDevicePreferences } from "@legioncode/client-ui";
import type { DesktopBuildInfo, WorkspacePickRequest } from "../../shared/desktop-api";
import { DesktopNavigation, useDesktopProjectNavigationShell } from "./DesktopProjectNavigation";
import { DesktopWorkspaceToast } from "./DesktopWorkspaceToast";
import { DesktopLocalWorkspace } from "./DesktopLocalWorkspace";
import { useDesktopCloudProjects } from "./useDesktopHostedSessions";
import { useDesktopHostedAccount, type DesktopHostedAccountControls } from "./useDesktopHostedAccount";

const DesktopHostedWorkspace = lazy(async () => ({
  default: (await import("./DesktopHostedWorkspace")).DesktopHostedWorkspace,
}));

/** Placement is a view choice. Mounted controllers retain their original request custody. */
export function DesktopHost() {
  const account = useDesktopHostedAccount();
  const { snapshot, busy, perform, error } = account;
  const [provider, setProvider] = useState<"github" | "google" | null>(null);
  const [remember, setRemember] = useState(false);
  if (provider) return <BrowserSignIn provider={provider}
    reopen={() => void window.desktop.hostedAccount({ operation: "reopen-login" })}
    back={() => void window.desktop.hostedAccount({ operation: "cancel-login" })} />;
  if (!snapshot && busy) return <ClientShellLoading label="Checking account" />;
  if (snapshot?.state === "sign_out_failed") return <main className="lc-welcome"><section>
    <p>Couldn’t confirm sign-out. Reconnect and try again.</p>
    <button onClick={() => void perform("disconnect")}>Retry sign-out</button>
  </section></main>;
  if (!snapshot?.account || !["signed_in", "offline"].includes(snapshot.state)) {
    const canResume = snapshot?.state === "saved" || snapshot?.state === "unavailable";
    const temporary = snapshot?.sessionOnlyByDefault && !remember;
    return <Welcome desktop busy={busy}
      signInOptions={snapshot?.sessionOnlyByDefault && <div className="sign-in__help">
        <label><input type="checkbox" disabled={busy} checked={remember}
          onChange={event => setRemember(event.target.checked)} /> Save new sign-in on this Mac</label>
        <p>{remember ? "Your sign-in will be saved in your local Desktop profile." : "New sign-ins last until you quit Desktop."}</p>
      </div>}
      resume={canResume ? () => void perform("resume") : undefined}
      error={error ?? (snapshot?.state === "unavailable" ? "Couldn’t open your saved session." : null)}
      retry={() => void perform(temporary ? "status" : "resume")} login={choice => {
      setProvider(choice);
      const operation = temporary ? (`temporary-${choice}` as const) : choice === "github" ? "connect" : "google";
      void perform(operation).finally(() => setProvider(null));
    }} />;
  }
  return <SignedIn key={snapshot.account.id} account={account} />;
}

function SignedIn({ account }: { account: DesktopHostedAccountControls }) {
  const profile = account.snapshot!.account!;
  const offline = account.snapshot?.state === "offline";
  const canUseCloud = !offline && profile.cloudAccess;
  const [build, setBuild] = useState<DesktopBuildInfo | null>(null);
  const [buildFailed, setBuildFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [placement, setPlacement] = useState<"local" | "cloud">(() => {
    if (!canUseCloud || account.snapshot?.pendingOpen) return "local";
    const { startupPlacement, lastPlacement } = readDevicePreferences();
    return startupPlacement === "last" ? lastPlacement : startupPlacement;
  });
  const [cloudVisited, setCloudVisited] = useState(placement === "cloud");
  const cloud = useDesktopCloudProjects(account.snapshot, build?.version, placement === "cloud", cloudVisited);
  useEffect(() => {
    if (readDevicePreferences().lastPlacement !== placement) updateDevicePreferences({ lastPlacement: placement });
  }, [placement]);
  const [nativeOpenRequest, setNativeOpenRequest] = useState<{ request: WorkspacePickRequest } | null>(
    account.snapshot?.pendingOpen ? { request: "open-folder" } : null,
  );
  const openLocal = (request: WorkspacePickRequest) => {
    setPlacement("local");
    setNativeOpenRequest({ request });
  };
  const choosePlacement = (next: "local" | "cloud") => {
    if (next === "cloud") setCloudVisited(true);
    setPlacement(next);
  };
  const warning = cloud.sessions.refreshWarning;
  const navigation = useDesktopProjectNavigationShell(cloud, placement, choosePlacement);
  useEffect(() => {
    let current = true;
    void window.desktop.getBuildInfo().then(
      (value) => { if (current) setBuild(value); },
      () => { if (current) setBuildFailed(true); },
    );
    return () => { current = false; };
  }, [attempt]);
  useEffect(() => window.desktop.onOpenWorkspaceRequested(() => {
    openLocal("open-folder");
  }), []);
  if (!build && buildFailed) return (
    <main className="grid h-full place-content-center gap-3 text-center">
      <p role="alert">Couldn’t load desktop information.</p>
      <button type="button" className="lc-key-action justify-self-center" onClick={() => {
        setBuildFailed(false);
        setAttempt(value => value + 1);
      }}>Retry</button>
    </main>
  );
  if (!build && placement === "cloud") return <ClientShellLoading label="Loading Cloud" />;
  return <DesktopNavigation.Provider value={navigation}><ThreadSidebarSession><AccountProvider actions={{
    user: profile, offline, busy: account.busy, error: account.error, refresh: account.refresh,
    link: provider => account.perform(provider === "github" ? "link-github" : "link-google"),
    remove: method => account.perform(method === "repositories" ? "remove-repositories" :
      method === "github" ? "unlink-github" : "unlink-google"),
    connectGit: () => account.perform("reauthorize"),
    deleteAccount: async confirmation => {
      const result = await account.perform({ operation: "delete-account", owner: profile.id, confirmation });
      if (result?.deletionBlocked) return result.deletionBlocked;
      if (result?.state !== "signed_out") throw new Error("Deletion could not be confirmed");
      return "deleted";
    },
    logout: async () => {
      const result = await account.perform("disconnect");
      if (result?.state !== "signed_out") throw new Error("Logout failed");
    },
    cloudClient: () => createHostedDesktopClient({
      accountId: profile.id, target: account.snapshot!.target, generation: account.snapshot!.generation,
    }, { clientVersion: build?.version ?? "0.1.0" }),
  }}>
    {navigation.link.error ? <DesktopWorkspaceToast notice={{ message: navigation.link.error }}
      onDismiss={navigation.link.dismiss} onAction={navigation.link.dismiss} />
      : warning && <DesktopWorkspaceToast notice={{ message: warning.message, action: "cloud" }}
      onDismiss={warning.dismiss} onAction={() => void warning.retry()} />}
    <div hidden={placement !== "local"} inert={placement !== "local"} className="h-full min-h-0">
      <DesktopLocalWorkspace build={build} hostedAccount={account} active={placement === "local"} onPlacementChange={navigation.switchLocation}
        nativeOpenRequest={nativeOpenRequest} />
    </div>
    {placement === "cloud" && !canUseCloud && <CloudPending offline={offline} waitlistUrl={profile.waitlistUrl}
      refresh={() => void account.refresh()} local={() => choosePlacement("local")}>
      <PendingMenu />
    </CloudPending>}
    {cloudVisited && canUseCloud && build ? <div hidden={placement !== "cloud"} inert={placement !== "cloud"} className="h-full min-h-0">
      <Suspense fallback={<ClientShellLoading label="Loading Cloud" />}>
        <DesktopHostedWorkspace onOpenLocal={openLocal} active={placement === "cloud"} build={build} cloud={cloud}
          account={account} onPlacementChange={navigation.switchLocation} />
      </Suspense>
    </div> : null}
  </AccountProvider></ThreadSidebarSession></DesktopNavigation.Provider>;
}
