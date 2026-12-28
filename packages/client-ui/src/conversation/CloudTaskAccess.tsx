import type { HostedWorkspaceConfiguration } from "@legioncode/sdk";
import { CircleHelp, Terminal } from "lucide-react";
import { useAppAccount } from "../account/AccountProvider.js";
import { EnvironmentDialog } from "../workspace/EnvironmentDialog.js";

const repositoryStatus = {
  readable: "Cloud can read this branch. Publishing requires a separate write check.",
  missing_grant: "Cloud couldn’t use a repository grant. Try Settings → Git & worktrees → Restore access.",
  denied: "GitHub couldn’t open this repository or branch. Check the branch and repository permissions.",
  changed: "The saved repository or revision has changed. Check the project in Git & worktrees.",
  unavailable: "Couldn’t verify this repository. Try again shortly.",
} satisfies Record<NonNullable<HostedWorkspaceConfiguration["repositoryAccess"]>, string>;

export function CloudTaskAccess({ config, checking, recheck, open, close }: {
  config?: HostedWorkspaceConfiguration; checking: boolean; recheck: () => void; open: boolean; close: () => void;
}) {
  const account = useAppAccount();
  const authority = config?.checkoutAuthority;
  const signed = authority === "signed";
  const checks = authority === "workspace" && config?.workspaceChecks;
  const label = checking ? "Checking task shell…" : checks ? "Offline Bash checks" : authority === "workspace" ? "Task shell unavailable"
    : signed ? "Isolated shell" : "Checkout unavailable";

  return <>
    <button type="button" aria-haspopup="dialog" onClick={recheck}
      className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-zinc-400 hover:bg-white/5 hover:text-zinc-100 focus-visible:ring-1 focus-visible:ring-zinc-500">
      <Terminal size={13} aria-hidden="true" />
      Cloud access
      <CircleHelp size={12} aria-hidden="true" />
    </button>
    {open && <EnvironmentDialog title="Cloud task access" width={420} close={close}>
      <div className="space-y-4 text-sm leading-relaxed">
        {account && <div className="flex items-center justify-between gap-2">
          <h3 className="font-medium">GitHub sign-in</h3>
          <span className="text-zinc-400">{account.user.providers.includes("github") ? "Connected" : "Not linked"}</span>
        </div>}
        <div role="status">
          <h3 className="break-words font-medium">{config ? config.repository.fullName + " · " + config.selectedBranch : "Repository"}</h3>
          <p className="text-zinc-400">{checking ? "Checking repository access…" : repositoryStatus[config?.repositoryAccess ?? "unavailable"]}</p>
        </div>
        <div role="status">
          <h3 className="font-medium">{label}</h3>
          {!checking && <p className="text-zinc-400">{signed
            ? "In Build mode, approved commands run in the task’s private checkout without internet access. Install dependencies during setup."
            : checks
              ? "Each command runs on a fresh offline copy of your edits and installed dependencies. Only file edits carry over between commands."
            : authority === "workspace"
              ? "Install scripts run during setup. Builds after edits need a verified Cloud command runner. GitHub permissions don’t control the shell."
              : "Cloud could not verify the checkout. Check again before starting a task."}</p>}
        </div>
        <button type="button" className="underline underline-offset-4" disabled={checking} onClick={recheck}>
          Check access again
        </button>
      </div>
    </EnvironmentDialog>}
  </>;
}
