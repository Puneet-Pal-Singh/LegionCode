import { useState } from "react";

export function DesktopCloudAgentsAction(): React.JSX.Element {
  const [opening, setOpening] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  async function openCloudAgents(): Promise<void> {
    setOpening(true);
    setLoadFailed(false);
    try {
      await window.desktop.openCloudAgents();
    } catch {
      setLoadFailed(true);
    } finally {
      setOpening(false);
    }
  }

  return (
    <>
      {loadFailed && <span className="desktop-cloud-error" role="alert">Could not open Cloud agents. Try again.</span>}
      <button type="button" disabled={opening} onClick={() => void openCloudAgents()}>
        {opening ? "Opening Cloud agents…" : "Cloud agents"}
      </button>
    </>
  );
}
