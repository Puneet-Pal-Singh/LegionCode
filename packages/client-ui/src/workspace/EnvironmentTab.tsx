import { createContext, useCallback, useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Cloud, Settings } from "lucide-react";
import { SectionHeading, summaryIconClass, summaryRowClass, summaryActionClass } from "./SummaryRows.js";
import type { HostedWorkspaceConfiguration } from "@legioncode/sdk";
import type { CloudInspectionResult } from "@repo/platform-protocol";
import { matchSetupChat } from "./cloudEnvironmentSetup.js";
import { CloudEnvironments, type EnvironmentProject, type EnvironmentTabOptions } from "./CloudEnvironments.js";

export const environmentTab = { id: "environment", kind: "environment", title: "Cloud environment" } as const;
type Target = NonNullable<EnvironmentTabOptions["initial"]>;
type Open = (target: Target) => void;
type Controller = {
  project: EnvironmentProject;
  register: (open: Open) => () => void;
  open: Open;
  revision: number;
  refresh: () => void;
};
export const EnvironmentTabContext = createContext<Controller | null>(null);

export function useEnvironmentController(project: EnvironmentProject | undefined, show?: () => void) {
  const opener = useRef<Open | null>(null);
  const [revision, setRevision] = useState(0);
  const register = useCallback((open: Open) => {
    opener.current = open;
    return () => { if (opener.current === open) opener.current = null; };
  }, []);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  return project && show ? {
    project, register, revision, refresh,
    open: (target: Target) => {
      opener.current?.(target);
      show();
    },
  } : null;
}

/** Both clients own their tab lists. Keep the editor mounted across tab switches. */
export function useEnvironmentTab(openTool: (tab: typeof environmentTab) => void) {
  const controller = useContext(EnvironmentTabContext);
  const register = controller?.register;
  const [initial, setInitial] = useState<Target>();
  const canClose = useRef<(() => boolean) | null>(null);
  useLayoutEffect(() => register?.(target => {
    setInitial(target);
    openTool(environmentTab);
  }), [register, openTool]);
  return {
    close: (id: string, closeTab: (id: string) => void) => {
      if (id !== environmentTab.id || canClose.current?.() !== false) closeTab(id);
    },
    content: controller
      ? <CloudEnvironments project={controller.project} tab={{ initial, canClose }} onChanged={controller.refresh} />
      : <p className="p-4 text-sm text-zinc-400">Open a Cloud project to manage environments.</p>,
  };
}

/** The chat snapshot takes precedence over the project's selection for new chats. */
export function EnvironmentSummaryRow({ close, pinned, pending, failed, hasRun, children }: {
  close: () => void;
  pinned?: Extract<CloudInspectionResult, { kind: "describe" }>;
  pending?: boolean;
  failed?: boolean;
  hasRun?: boolean;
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
  const setup = legacy?.matches ? legacy.entry : undefined;
  const pinnedName = pinned?.name || setup?.draft.name || (pinned?.repositories.length ? "Saved environment" : undefined);
  const label = pinnedName || (controller ? selected : failed ? "Environment unavailable" : "Default environment");
  const collapse = () => {
    setExpanded(false);
    trigger.current?.focus();
  };
  return <section aria-label="Cloud environment" onKeyDown={event => {
    if (expanded && event.key === "Escape") {
      event.stopPropagation();
      collapse();
    }
  }}>
    <SectionHeading>
      {controller ? <>
        <button ref={trigger} type="button" className="flex items-center gap-1 py-1 hover:text-white"
          aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(!expanded)}>
          Environment <ChevronDown size={13} className={expanded ? "rotate-180" : ""} aria-hidden />
        </button>
        <button type="button" aria-label="Environment settings" title="Environment settings"
          disabled={pending || Boolean(pinned?.repositories.length && !pinned.name && !selected)}
          className={"grid size-7 place-items-center hover:text-white " + summaryActionClass}
          onClick={() => {
            controller.open({ name: pinned?.name, setupId: pinned?.setupEnvironmentId ?? setup?.id, useProjectDefault: !pinnedName });
            close();
          }}>
          <Settings size={15} aria-hidden />
        </button>
      </> : "Environment"}
    </SectionHeading>
    {controller && <div id={listId} hidden={!expanded}>
      <p className="px-2.5 py-1 text-xs text-zinc-400">For new chats in this project</p>
      <CloudEnvironments key={scope} project={controller.project} choicesOnly
        onLabel={(name, config) => setChoice({ scope, name, config })} onChanged={controller.refresh} menu={collapse} />
    </div>}
    {!expanded && <button type="button" className={summaryRowClass + " " + summaryActionClass}
      disabled={!controller} onClick={() => setExpanded(true)}>
      <Cloud className={summaryIconClass} aria-hidden />
      <span className="truncate" title={label}>{pending ? "Loading environment…" : label || "Loading environment…"}</span>
      {hasRun && !pinnedName && selected && selected !== "Default environment" &&
        <span className="ml-auto shrink-0 text-xs text-zinc-400">For new chats</span>}
    </button>}
    {children}
  </section>;
}
