import { dialog, type BrowserWindow } from "electron";
import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { resolveTrustedMacGitExecutable } from "@legioncode/app-server/local-mac-git-execution";
import type { DesktopLocalPublicationCommand } from "../shared/local-publication";
import type { HostedRequestScope } from "../shared/hosted-request";
import type { LocalAppServerSupervisor } from "./local-app-server-supervisor";
import {
  createLocalGitHubPublishHost,
  type DesktopLocalGitHubPublishHost,
} from "./local-github-publish-host";
import type { LocalPublicationCredentials } from "./local-publication-credentials";
import { createLocalReviewedCommitPublication } from "./local-reviewed-commit-publication";

export class LocalPublicationController {
  private active: { abort: AbortController; settled: Promise<unknown>; scope: HostedRequestScope } | null = null;
  private host: DesktopLocalGitHubPublishHost | null = null;
  private service: ReturnType<typeof createLocalReviewedCommitPublication> | null = null;
  private closing = false;

  constructor(
    private readonly userData: string,
    private readonly supervisor: LocalAppServerSupervisor,
    private readonly credentials: LocalPublicationCredentials,
  ) {}

  async request(command: DesktopLocalPublicationCommand, window: BrowserWindow, windowCurrent: () => boolean) {
    if (process.platform !== "darwin" || this.closing || this.active || !windowCurrent()) {
      return { status: "unavailable" } as const;
    }
    if ((command.type === "local-publication-status" || command.type === "publish-reviewed-commit") &&
        this.supervisor.getEnvironment().status !== "ready") {
      return { status: "unavailable" } as const;
    }
    const scope = this.credentials.currentScope();
    const sameAccount = (current: HostedRequestScope | null) => current?.target === command.scope.target &&
      current.accountId === command.scope.accountId && current.generation === command.scope.generation;
    if (!scope || !sameAccount(scope)) return { status: "unavailable" } as const;
    const abort = new AbortController();
    const abortWindow = () => abort.abort();
    window.once("closed", abortWindow);
    const settled = Promise.resolve().then(() => this.dispatch(command, scope, window, abort.signal, windowCurrent));
    this.active = { abort, settled, scope };
    try {
      const result = await settled;
      return windowCurrent() && sameAccount(this.credentials.currentScope()) ? result : { status: "unavailable" } as const;
    } finally {
      window.removeListener("closed", abortWindow);
      this.active = null;
    }
  }

  async close(): Promise<void> {
    this.closing = true;
    const active = this.active;
    active?.abort.abort();
    await active?.settled;
    if (this.host && !await this.host.shutdown()) {
      throw new Error("GitHub publishing resource closure is unconfirmed");
    }
  }

  private async dispatch(
    command: DesktopLocalPublicationCommand,
    scope: HostedRequestScope,
    window: BrowserWindow,
    signal: AbortSignal,
    windowCurrent: () => boolean,
  ) {
    try {
      const service = this.service ??= await this.createService();
      signal.throwIfAborted();
      if (!service || !windowCurrent()) return { status: "unavailable" } as const;
      if (command.type === "local-publication-status") {
        const available = await this.credentials.available(scope, signal);
        return { status: available && windowCurrent() ? "available" : "unavailable" } as const;
      }
      if (command.type === "reconcile-local-publication") return await service.reconcile(command.operationId, signal);
      const account = { target: scope.target, accountId: scope.accountId };
      if (command.type === "read-reviewed-publication") {
        const { turnId, artifactId, commitSha } = command;
        return await service.readForReview({ ...account, turnId, artifactId, commitSha }, signal);
      }
      return await service.publish(command, account, async (plan, approvalSignal) => {
        if (!windowCurrent() || approvalSignal.aborted) return false;
        const choice = await dialog.showMessageBox(window, {
          type: "question",
          title: "Publish reviewed changes",
          message: "Push this commit and open a draft pull request?",
          detail: [
            `GitHub repository: ${plan.target.owner}/${plan.target.name}`,
            `GitHub account ID: ${plan.target.accountId}`,
            `Base branch: ${plan.base.branch}`,
            `New branch: ${plan.headBranch}`,
            `Reviewed commit: ${plan.commit.sha}`,
            `Pull request title: ${plan.pullRequest.title}`,
          ].join("\n"),
          buttons: ["Cancel", "Publish draft PR"],
          defaultId: 0,
          cancelId: 0,
          signal: approvalSignal,
        });
        return choice.response === 1 && windowCurrent() && !approvalSignal.aborted;
      }, signal);
    } catch {
      return { status: "unavailable" } as const;
    }
  }

  private async createService() {
    const userData = await realpath(this.userData);
    const scratchParent = join(userData, "local-github-publish-scratch-v1");
    await mkdir(scratchParent, { recursive: true, mode: 0o700 });
    const gitExecutable = resolveTrustedMacGitExecutable();
    const scope = () => {
      const current = this.active?.scope;
      if (!current) throw new Error("The GitHub publication account is unavailable");
      return current;
    };
    const host = await createLocalGitHubPublishHost({
      gitExecutable,
      scratchParent,
      repositoryReads: this.credentials.repositoryReads(scope),
      withInstallationCredential: (operationId, target, signal, use) =>
        this.credentials.borrow(scope(), operationId, target, signal, use),
    });
    this.host = host;
    return createLocalReviewedCommitPublication({
      userData, host,
      exportReviewedCommit: (request, signal) => this.supervisor.exportReviewedCommit(request, signal),
    });
  }
}
