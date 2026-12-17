import type { SettingsSection } from "@legioncode/client-ui";
import { useEffect, useState } from "react";
import type { HostedAccountSnapshot } from "../../shared/hosted-account";
import type { DesktopHostedAccountControls } from "./useDesktopHostedAccount";

interface Options {
  active: boolean;
  account: DesktopHostedAccountControls;
  canOpen: boolean;
  settings: SettingsSection | null;
  setSettings: (section: SettingsSection | null) => void;
}

type Intent = { owner: string; phase: "access" | "picker" | "manage" };

// Browser authorization replaces the connection generation for the same account.
function ownerOf(snapshot: HostedAccountSnapshot | null) {
  return snapshot?.state === "signed_in" && snapshot.account?.cloudAccess
    ? JSON.stringify([snapshot.target, snapshot.account.id]) : null;
}

function githubLinked(snapshot: HostedAccountSnapshot | null) {
  return snapshot?.account?.providers.includes("github") ?? false;
}

/** Resume an explicit project choice only while its Cloud view and owner are current. */
export function useDesktopRepositoryPicker({ active, account, canOpen, settings, setSettings }: Options) {
  const [intent, setIntent] = useState<Intent | null>(null);
  const owner = ownerOf(account.snapshot);
  const linked = githubLinked(account.snapshot);

  const openPicker = () => {
    if (!active || !owner || !canOpen) return;
    setIntent({ owner, phase: linked ? "picker" : "access" });
    setSettings(linked ? null : "git");
  };
  const closePicker = () => setIntent(null);
  const closeSettings = () => {
    setSettings(null);
    setIntent(null);
  };

  useEffect(() => {
    if (!intent) return;
    if (!active || intent.owner !== owner) {
      setIntent(null);
      if (intent.phase === "access") setSettings(null);
    } else if (intent.phase === "access") {
      if (settings !== "git") setIntent(null);
      else if (linked && canOpen) {
        setSettings(null);
        setIntent({ owner, phase: "picker" });
      }
    } else if (intent.phase === "picker" && !linked) {
      setIntent(null);
    }
  }, [active, canOpen, linked, intent, owner, settings, setSettings]);

  const manageGitHubAccess = async () => {
    if (!active || !owner || intent?.phase !== "picker" || intent.owner !== owner) return;
    const pending: Intent = { owner, phase: "manage" };
    setIntent(pending);
    const next = await account.perform("reauthorize");
    setIntent(current => current !== pending ? current :
      ownerOf(next) === owner && githubLinked(next) ? { owner, phase: "picker" } : null);
  };

  const pickerOpen = active && linked && intent?.phase === "picker" && intent.owner === owner;
  return { pickerOwner: owner, pickerOpen, openPicker, closePicker, manageGitHubAccess, closeSettings };
}
