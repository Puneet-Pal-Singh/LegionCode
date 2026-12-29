import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Cloud, FolderGit2, Globe, KeyRound, Laptop, Lock, Settings, Terminal, Variable } from "lucide-react";
import { SectionHeading, summaryIconClass, summaryRowClass, summaryActionClass } from "./SummaryRows.js";
import type { HostedWorkspaceConfiguration } from "@legioncode/sdk";
import type { CloudInspectionResult } from "@repo/platform-protocol";
import { matchSetupChat } from "./cloudEnvironmentSetup.js";
import { EnvironmentTabContext, type Target } from "./EnvironmentTabContext.js";
import { CloudEnvironments, type EnvironmentGuard } from "./CloudEnvironments.js";

export const environmentTab = { id: "environment", kind: "environment", title: "Cloud environment" } as const;
/** Both clients own their tab lists. Keep the editor mounted across tab switches. */
export function useEnvironmentTab(openTool: (tab: typeof environmentTab) => void, navigationGuard?: EnvironmentGuard) {
  const controller = useContext(EnvironmentTabContext);
  const register = controller?.register;
  const [request, setRequest] = useState<{ target: Target; scope: string; serial: number }>();
  const scope = controller?.project.scopeKey;
  const tabGuard: EnvironmentGuard = useRef(null);
  const leaveGuard = navigationGuard ?? tabGuard;
  useLayoutEffect(() => register?.(target => {
    if (!scope) return false;
    const open = () => {
      setRequest(previous => ({ target, scope, serial: (previous?.serial ?? 0) + 1 }));
      openTool(environmentTab);
    };
    if (leaveGuard.current) leaveGuard.current(open);
    else open();
    return true;
  }), [register, openTool, scope, leaveGuard]);
  return {
    close: (id: string, closeTab: (id: string) => void) => {
      const close = () => {
        if (id === environmentTab.id) setRequest(undefined);
        closeTab(id);
      };
      if (id === environmentTab.id && leaveGuard.current) leaveGuard.current(close);
      else close();
    },
    content: controller
      ? <CloudEnvironments key={request?.serial ?? 0} project={controller.project}
          tab={{ initial: request && request.scope === scope ? request.target : undefined, leaveGuard }} onChanged={controller.refresh} />
      : <p className="p-4 text-sm text-zinc-400">Open a Cloud project to manage environments.</p>,
  };
}

/** The chat snapshot takes precedence over the project's selection for new chats. */
export function EnvironmentSummaryRow({ close, sessionId, pinned, pending, failed, hasRun, connections, children }: {
  close: () => void;
  sessionId?: string;
  pinned?: Extract<CloudInspectionResult, { kind: "describe" }>;
  pending?: boolean;
  failed?: boolean;
  hasRun?: boolean;
  connections?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const controller = useContext(EnvironmentTabContext);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const [choice, setChoice] = useState<{ scope: string; name: string; config?: HostedWorkspaceConfiguration }>();
  const scope = JSON.stringify([controller?.project.scopeKey, controller?.project.workspaceId, controller?.revision]);
  const active = choice?.scope === scope ? choice : undefined;
  const selected = active?.name;
  const title = controller?.project.sessionTitle;
  const legacy = active?.config && pinned?.repositories.length && !pinned.name && !pinned.setupEnvironmentId && title?.startsWith("Set up ")
    ? matchSetupChat(active.config, pinned, title) : undefined;
  const setup = pinned?.setupEnvironmentId
    ? active?.config?.catalog?.environments.find(item => item.id === pinned.setupEnvironmentId)
    : legacy?.matches ? legacy.entry : undefined;
  const setupChat = Boolean(setup || pinned?.setupEnvironmentId);
  const access = setup?.draft.access;
  const network = !access ? "Legacy network defaults" : access.unrestricted ? "Unrestricted internet" :
    [access.packages && "Package managers", access.domains.length && "Allowed domains (" + access.domains.length + ")"].filter(Boolean).join(" + ") || "Restricted";
  const details = setup ? [
    { icon: Laptop, text: setup.draft.name },
    ...setup.draft.repositories.map(repo => ({ icon: FolderGit2, text: repo.owner + "/" + repo.name })),
    ...(access ? [{ icon: KeyRound, text: access.secrets.length ? "HTTP secrets (" + access.secrets.length + ")" : "No HTTP secrets" }] : []),
    ...(access?.variables.length ? [{ icon: Variable, text: "Environment variables (" + access.variables.length + ")" }] : []),
    { icon: Globe, text: network },
    ...(access?.ports.length ? [{ icon: Globe, text: "Preview ports " + access.ports.join(", ") }] : []),
    ...(access?.ssh ? [{ icon: Terminal, text: "SSH requested" }] : []),
    { icon: Lock, text: "Only me" },
  ] : [];
  const pinnedName = pinned?.name || setup?.draft.name || (pinned?.repositories.length ? "Saved environment" : undefined);
  const label = pinnedName || (failed ? "Environment unavailable" : hasRun || !controller ? "Default environment" : selected);
  const openSettings = () => {
    if (controller?.open({ setupChat, pin: sessionId && pinned?.snapshotId ? { sessionId, snapshotId: pinned.snapshotId } : undefined, name: pinned?.name, setupId: pinned?.setupEnvironmentId ?? pinned?.environmentId ?? setup?.id,
      useProjectDefault: !pinnedName && !hasRun })) close();
  };
  const collapse = () => {
    setExpanded(false);
    trigger.current?.focus();
  };
  // Setup starts expanded. The regular chat menu starts with the project picker closed.
  const showing = setupChat ? !expanded : expanded;
  return <section aria-label="Cloud environment" onKeyDown={event => {
    if (showing && event.key === "Escape") {
      event.stopPropagation();
      setExpanded(setupChat);
      trigger.current?.focus();
    }
  }}>
    <SectionHeading>
      {controller ? <>
        <button ref={trigger} type="button" className="flex items-center gap-1 py-1 hover:text-white"
          aria-expanded={showing} aria-controls={listId} onClick={() => setExpanded(!expanded)}>
          {setupChat ? "Environment" : "Cloud environment"} <ChevronDown size={13} className={showing ? "rotate-180" : ""} aria-hidden />
        </button>
        <button type="button" aria-label="Environment settings" title="Environment settings"
          disabled={pending || Boolean(pinned?.repositories.length && !pinned.name && !selected)}
          className={"grid size-7 place-items-center hover:text-white " + summaryActionClass}
          onClick={openSettings}>
          <Settings size={15} aria-hidden />
        </button>
      </> : "Cloud environment"}
    </SectionHeading>
    {controller && <div id={listId} hidden={!showing}>
      <div hidden={setupChat}>
        <CloudEnvironments key={scope} project={controller.project} choicesOnly
          onLabel={(name, config) => setChoice({ scope, name, config })} onChanged={controller.refresh} menu={collapse} />
      </div>
      {setupChat && <>
        <button type="button" className={summaryActionClass + " w-full text-left"} onClick={openSettings}>
          {setup && <span className="text-xs text-zinc-400">Saved settings</span>}
          {setup ? details.map(({ icon: Icon, text }, index) =>
            <span key={index} className={summaryRowClass}><Icon className={summaryIconClass}/>
              <span className="truncate" title={text}>{text}</span>
            </span>) : <span className={summaryRowClass}>{selected ? "Environment unavailable" : "Loading environment…"}</span>}
        </button>
        {children}
      </>}
    </div>}
    {!setupChat && !expanded && <button type="button" className={summaryRowClass + " " + summaryActionClass}
      disabled={!controller || pending} onClick={openSettings}>
      <Cloud className={summaryIconClass} aria-hidden />
      <span className="truncate" title={label}>{pending ? "Loading environment…" : label || "Loading environment…"}</span>

    </button>}
    {!setupChat && <>{connections}{children}</>}
  </section>;
}
