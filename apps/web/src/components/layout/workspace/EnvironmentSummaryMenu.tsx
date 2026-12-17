import { useEffect, useState } from "react";
import {
  EnvironmentSummaryMenu as SharedEnvironmentSummaryMenu,
  type EnvironmentSummaryMenuProps as SharedEnvironmentSummaryMenuProps,
} from "@legioncode/client-ui";
import type { Branch, Repository } from "../../../services/GitHubService";
import { listBranches } from "../../../services/GitHubService";
import { BranchSelectorPanel } from "../../github/BranchSelector";
import { dispatchOpenSettingsDialog } from "../../../lib/settings-dialog-events";
import { useAuth } from "../../../contexts/AuthContext";

export type EnvironmentSummaryMenuProps = Omit<
  SharedEnvironmentSummaryMenuProps,
  "repo" | "renderBranchPanel"
> & { repo: Repository | null };

export function EnvironmentSummaryMenu(props: EnvironmentSummaryMenuProps) {
  const { user } = useAuth();
  const { repo, onBranchChange, branch } = props;
  const accountId = user?.id ?? null;
  return (
    <SharedEnvironmentSummaryMenu
      {...props}
      onOpenEnvironment={() => dispatchOpenSettingsDialog("environment")}
      renderBranchPanel={repo && onBranchChange ? (panel) => (
        <SummaryBranchPanel
          key={JSON.stringify([accountId, repo.owner.login, repo.name])}
          accountId={accountId}
          owner={repo.owner.login}
          name={repo.name}
          currentBranch={branch}
          onBranchChange={onBranchChange}
          panel={panel}
        />
      ) : undefined}
    />
  );
}

function SummaryBranchPanel({
  owner, name, accountId, currentBranch, onBranchChange, panel,
}: {
  owner: string;
  name: string;
  accountId: string | null;
  currentBranch: string;
  onBranchChange: (branch: string) => void;
  panel: Parameters<NonNullable<SharedEnvironmentSummaryMenuProps["renderBranchPanel"]>>[0];
}) {
  const [result, setResult] = useState<Branch[] | "failed" | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  useEffect(() => {
    let active = true;
    void listBranches(owner, name, accountId).then(
      (items) => { if (active) setResult(items); },
      () => { if (active) setResult("failed"); },
    );
    return () => { active = false; };
  }, [accountId, owner, name, retryCount]);

  return (
    <BranchSelectorPanel
      branches={Array.isArray(result) ? result : []}
      currentBranch={currentBranch}
      isLoading={result === null}
      loadError={result === "failed" ? "Branches could not be loaded." : null}
      onRetry={() => {
        setResult(null);
        setRetryCount((count) => count + 1);
      }}
      panelRef={panel.panelRef}
      style={panel.style}
      className="fixed left-0 top-0 z-[130] overflow-y-auto"
      onBranchSelect={(selected) => {
        onBranchChange(selected);
        panel.onClose();
      }}
    />
  );
}
