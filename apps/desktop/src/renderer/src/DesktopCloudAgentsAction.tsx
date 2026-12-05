import { useState } from "react";

export function DesktopCloudAgentsAction(): React.JSX.Element {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function openCloudAgents(): Promise<void> {
    setOpening(true);
    setError(null);
    try {
      if (await window.desktop.openCloudAgents() === "update-required") {
        setError("Cloud agents is waiting for a hosted service update that enables browser sign-in and credential consent. Try again later.");
      }
    } catch {
      setError("Could not open Cloud agents. Try again.");
    } finally {
      setOpening(false);
    }
  }

  return (
    <>
      {error && <span className="desktop-cloud-error" role="alert">{error}</span>}
      <button type="button" disabled={opening} onClick={() => void openCloudAgents()}>
        {opening ? "Opening Cloud agents…" : "Cloud agents"}
      </button>
    </>
  );
}
