import type { HostedWorkspaceConfiguration } from "@legioncode/sdk";
import { CircleHelp, Terminal } from "lucide-react";
import { useState } from "react";
import { hasRepositoryScope, useAppAccount } from "../account/AccountProvider.js";
import { EnvironmentDialog } from "../workspace/EnvironmentDialog.js";

type Authority = HostedWorkspaceConfiguration["checkoutAuthority"];

export function CloudTaskAccess({ authority, checking, recheck }: { authority: Authority; checking: boolean; recheck: () => void }) {
  const [open, setOpen] = useState(false);
  const account = useAppAccount();
  const needsGitHub = account && hasRepositoryScope(account.user) === false;
  const signed = authority === "signed";
  const label = checking ? "Checking task shell…" : authority === "workspace" ? "Task shell unavailable"
    : signed ? "Isolated shell" : "Checkout unavailable";

  return <>
    <button type="button" aria-haspopup="dialog" onClick={() => setOpen(true)}
      className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-zinc-400 hover:bg-white/5 hover:text-zinc-100 focus-visible:ring-1 focus-visible:ring-zinc-500">
      <Terminal size={13} aria-hidden="true" />
      {needsGitHub ? "GitHub access required" : label}
      <CircleHelp size={12} aria-hidden="true" />
    </button>
    {open && <EnvironmentDialog title="Cloud task access" width={420} close={() => setOpen(false)}>
      <div className="space-y-4 text-sm leading-relaxed">
        <div>
          <h3 className="font-medium">GitHub repository</h3>
          <p className="text-zinc-400">{needsGitHub
            ? "Repository access is missing. Check Settings → Git & worktrees → Choose repository. Saved changes remain available for review."
            : "Cloud checks access to the selected repository before checkout and again before publishing a pull request."}</p>
        </div>
        <div role="status">
          <h3 className="font-medium">{label}</h3>
          {!checking && <p className="text-zinc-400">{signed
            ? "In Build mode, approved commands run in the task’s private checkout without internet access. Install dependencies during setup."
            : authority === "workspace"
              ? "This deployment supports file edits. Install scripts run during setup. Running builds after edits requires a verified Cloud command runner. Changing GitHub permissions won’t enable it."
              : "Cloud could not verify the checkout. Check again before starting a task."}</p>}
        </div>
        <button type="button" className="underline underline-offset-4" disabled={checking} onClick={recheck}>
          Check runner again
        </button>
      </div>
    </EnvironmentDialog>}
  </>;
}
