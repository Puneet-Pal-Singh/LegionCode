import { ClientErrorBoundary, DeviceAppearance } from "@legioncode/client-ui";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DesktopHost } from "./DesktopHost";
import { DesktopZoomControls } from "./DesktopZoomControls";

const root = document.getElementById("root");
if (!root) {
  throw new Error("Desktop renderer root is missing");
}

createRoot(root).render(
  <StrictMode>
    <ClientErrorBoundary>
      <DeviceAppearance>
        <DesktopHost />
        <DesktopZoomControls />
      </DeviceAppearance>
    </ClientErrorBoundary>
  </StrictMode>,
);
