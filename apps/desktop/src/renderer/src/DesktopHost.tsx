import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { ClientShellLoading, readDevicePreferences, updateDevicePreferences } from "@legioncode/client-ui";
import type { DesktopBuildInfo } from "../../shared/desktop-api";
import { DesktopLocalWorkspace } from "./DesktopLocalWorkspace";
import { useDesktopHostedAccount } from "./useDesktopHostedAccount";

const DesktopHostedWorkspace = lazy(async () => ({
  default: (await import("./DesktopHostedWorkspace")).DesktopHostedWorkspace,
}));

/** Placement is a view choice. Mounted controllers retain their original request custody. */
export function DesktopHost() {
  const account = useDesktopHostedAccount();
  const [build, setBuild] = useState<DesktopBuildInfo | null>(null);
  const [placement, setPlacement] = useState<"local" | "cloud">(() => {
    const { startupPlacement, lastPlacement } = readDevicePreferences();
    return startupPlacement === "last" ? lastPlacement : startupPlacement;
  });
  const [cloudVisited, setCloudVisited] = useState(placement === "cloud");
  useEffect(() => {
    if (readDevicePreferences().lastPlacement !== placement) updateDevicePreferences({ lastPlacement: placement });
  }, [placement]);
  const [nativeOpenRequestId, setNativeOpenRequestId] = useState(0);
  const currentPlacement = useRef(placement);
  currentPlacement.current = placement;
  const choosePlacement = (next: "local" | "cloud") => {
    if (next === "cloud") setCloudVisited(true);
    setPlacement(next);
  };
  useEffect(() => {
    let current = true;
    void window.desktop.getBuildInfo().then((value) => { if (current) setBuild(value); });
    return () => { current = false; };
  }, []);
  useEffect(() => window.desktop.onOpenWorkspaceRequested(() => {
    if (currentPlacement.current !== "cloud") return;
    setPlacement("local");
    setNativeOpenRequestId((value) => value + 1);
  }), []);
  if (!build && placement === "cloud") return <ClientShellLoading label="Loading Cloud" />;
  return <>
    <div hidden={placement !== "local"} inert={placement !== "local"} className="h-full min-h-0">
      <DesktopLocalWorkspace build={build} active={placement === "local"} onPlacementChange={choosePlacement}
        hostedAccount={account} nativeOpenRequestId={nativeOpenRequestId} />
    </div>
    {cloudVisited && build ? <div hidden={placement !== "cloud"} inert={placement !== "cloud"} className="h-full min-h-0">
      <Suspense fallback={<ClientShellLoading label="Loading Cloud" />}>
        <DesktopHostedWorkspace active={placement === "cloud"} build={build}
          account={account} onPlacementChange={choosePlacement} />
      </Suspense>
    </div> : null}
  </>;
}
