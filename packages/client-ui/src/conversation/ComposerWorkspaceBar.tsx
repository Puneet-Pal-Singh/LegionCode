import type { HostedWorkspaceConfiguration } from "@legioncode/sdk";
import { CloudTaskAccess } from "./CloudTaskAccess.js";
import { EnvironmentTabContext } from "../workspace/EnvironmentTabContext.js";
import { CloudEnvironments, publishedEnvironmentName, type EnvironmentControls } from "../workspace/CloudEnvironments.js";
import { Check, ChevronDown, ChevronRight, Cloud, Folder, Folders, Plus, LaptopMinimal, type LucideIcon } from "lucide-react";
import { createPortal } from "react-dom";
import { useCallback, useContext, useEffect, useEffectEvent, useId, useMemo, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactElement, type ReactNode } from "react";
import { shouldIgnoreGlobalKeyDown } from "../hooks/global-keydown.js";
import { useOutsideDismiss } from "../hooks/useOutsideDismiss.js";
import { useViewportPopoverPosition } from "../hooks/useViewportPopoverPosition.js";
import { pickerRow, workspacePickerPosition, WorkspacePickerSearch } from "./WorkspacePickerPanel.js";

type Placement = "local" | "cloud";
type WorkspaceChip = {
  label: string;
  onOpen?: () => void | Promise<void>;
  unavailableReason?: string;
};

export interface ComposerWorkspaceBarProps {
  /** Current host-owned workspace/grant/Thread scope; not execution authority. */
  scopeKey: string;
  project: WorkspaceChip;
  /** Hosts may retain an existing picker around the actual project trigger. */
  renderProjectTrigger?: (trigger: ReactElement<ButtonHTMLAttributes<HTMLButtonElement>>) => ReactNode;
  localMachine?: { name: string; platformLabel: string };
  placement: Placement;
  placementOptions: readonly { value: Placement; unavailableReason?: string }[];
  onPlacementChange?: (placement: Placement) => void | Promise<void>;
  environments?: EnvironmentControls;
  onDestination?: (configuration: HostedWorkspaceConfiguration | undefined) => void;
  projectless?: boolean;
  cloudProjects?: {
    items: readonly { id: string; label: string }[];
    onOpen: (workspaceId?: string) => void;
    loading?: boolean;
  };
  onWorktrees?: () => void;
  branchControl?: ReactNode;
  disabledReason?: string;
}

const PLACEMENT_LABELS: Record<Placement, string> = {
  local: "This computer",
  cloud: "Cloud",
};
export const composerWorkspaceChipClass = "inline-flex h-8 min-w-0 max-w-full items-center gap-1.5 rounded-lg px-2 text-base text-zinc-400 transition hover:bg-white/5 hover:text-zinc-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-zinc-500 disabled:cursor-not-allowed disabled:opacity-50";

/** Shared presentation only. Hosts own selection, command delivery and error notices. */
export function ComposerWorkspaceBar(props: ComposerWorkspaceBarProps): React.JSX.Element {
  const { scopeKey, project, placement, placementOptions, disabledReason } = props;
  const latest = useRef(props);
  latest.current = props;
  const [openScope, setOpenScope] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const placementReasonId = useId();
  const isOpen = openScope === scopeKey && !disabledReason;
  const [accessScope, setAccessScope] = useState<string>();
  const [checkingAccess, setCheckingAccess] = useState(false);
  const [runnerCheck, setRunnerCheck] = useState(0);
  const [choice, setChoice] = useState<{ scope: string; name: string; config?: HostedWorkspaceConfiguration }>();
  const [search, setSearch] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const menuVisible = isOpen && !dialogOpen;
  const [submenu, setSubmenu] = useState(false);
  const { environments, cloudProjects } = props;
  const environmentTab = useContext(EnvironmentTabContext);
  const environmentScope = JSON.stringify([scopeKey, environments?.project.scopeKey, environments?.project.workspaceId]);
  const showAccess = accessScope === environmentScope;
  // Only opening or explicitly rechecking the dialog should trigger a probe.
  // Dismissal must leave the confirmed destination available to Send.
  const needsProbe = useEffectEvent(() => showAccess);
  useEffect(() => { setAccessScope(undefined); }, [environmentScope]);
  const hasCloudMenu = Boolean(environments || cloudProjects);
  const currentCloudProject = cloudProjects?.items.find(item => item.id === environments?.project.workspaceId);
  const showCloud = () => {
    setSubmenu(true);
    requestAnimationFrame(() => panelRef.current?.querySelector<HTMLButtonElement>('[aria-label="Cloud environments"] button')?.focus());
  };
  const projectClient = environments?.project.client;
  const workspaceId = environments?.project.workspaceId;
  useEffect(() => {
    if (!projectClient || !workspaceId || isOpen) return;
    let active = true;
    const probe = needsProbe();
    if (!probe) latest.current.onDestination?.(undefined);
    setCheckingAccess(probe);
    void projectClient.readHostedWorkspaceConfiguration({
      workspaceId, includeEnvironments: true, ...(probe && { checkRepositoryAccess: true, includeWorkspaceChecks: true }),
    }).then(config => {
      if (!active) return;
      const current = workspaceId === config.workspaceId ? config : undefined;
      const name = current && publishedEnvironmentName(current);
      setChoice({ scope: environmentScope, name: name ?? "Environment unavailable", config: current });
      latest.current.onDestination?.(current?.checkoutAuthority && name ? current : undefined);
    }, () => {
      if (!active) return;
      setChoice({ scope: environmentScope, name: "Environment unavailable" });
      latest.current.onDestination?.(undefined);
    })
      .finally(() => { if (active) setCheckingAccess(false); });
    return () => { active = false; };
  }, [environmentScope, projectClient, workspaceId, isOpen, environmentTab?.revision, runnerCheck]);
  const label = choice?.scope === environmentScope ? choice.name : undefined;
  const closeMenu = useCallback(() => { setOpenScope(null); setDialogOpen(false); setSearch(""); setSubmenu(false); }, []);
  const insideRefs = useMemo(() => [panelRef], []);
  const menuStyle = useViewportPopoverPosition(menuVisible, triggerRef, panelRef, {
    ...workspacePickerPosition, minSpaceBelow: 124,
    preferredWidth: hasCloudMenu && submenu ? 2 * workspacePickerPosition.preferredWidth + 4 : workspacePickerPosition.preferredWidth,
  });
  useOutsideDismiss(triggerRef, menuVisible, closeMenu, {
    additionalRefs: insideRefs,
    escapeFocusRef: triggerRef,
  });
  useEffect(closeMenu, [closeMenu, scopeKey, environmentScope, placement, disabledReason]);

  useEffect(() => {
    if (!isOpen || menuStyle.visibility !== "visible") return;
    const panel = panelRef.current;
    const selected = panel?.querySelector<HTMLButtonElement>('[aria-checked="true"]:not(:disabled)');
    const first = panel?.querySelector<HTMLButtonElement>('button:not(:disabled)');
    (selected ?? first ?? panel)?.focus({ preventScroll: true });
  }, [isOpen, menuStyle.visibility]);

  const closeAndRestoreFocus = () => {
    closeMenu();
    if (latest.current.scopeKey === scopeKey && !triggerRef.current?.disabled)
      triggerRef.current?.focus({ preventScroll: true });
  };
  const openProject = () => {
    const current = latest.current;
    const chip = current.project;
    if (current.scopeKey !== scopeKey || current.disabledReason || chip?.unavailableReason || !chip?.onOpen) return;
    closeMenu();
    void chip.onOpen();
  };
  const selectPlacement = (value: Placement) => {
    const current = latest.current;
    const option = current.placementOptions.find((item) => item.value === value);
    if (current.scopeKey !== scopeKey || current.disabledReason || !option || option.unavailableReason) return;
    if (value !== current.placement && !current.onPlacementChange) return;
    closeAndRestoreFocus();
    if (value !== current.placement) void current.onPlacementChange?.(value);
  };
  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!menuVisible || shouldIgnoreGlobalKeyDown(event.nativeEvent)) return;
    if (hasCloudMenu && event.key === "ArrowRight" &&
        event.target instanceof HTMLButtonElement && event.target.getAttribute("aria-haspopup") === "menu") {
      event.preventDefault();
      showCloud();
      return;
    }
    if (event.key === "ArrowLeft" && submenu) {
      event.preventDefault();
      setSubmenu(false);
      panelRef.current?.querySelector<HTMLButtonElement>('[aria-haspopup="menu"]')?.focus();
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeAndRestoreFocus();
      return;
    }
    if (event.key === "Tab") {
      closeAndRestoreFocus();
      return;
    }
    const items = Array.from(panelRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []).filter(item => !item.closest('[hidden]'));
    if (items.length === 0) return;
    const index = items.findIndex((item) => item === document.activeElement);
    const next = event.key === "ArrowDown" ? (index + 1) % items.length
      : event.key === "ArrowUp" ? (index <= 0 ? items.length : index) - 1
      : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    items[next]?.focus({ preventScroll: true });
  };
  const projectReason = disabledReason ?? project.unavailableReason ??
    (!project.onOpen && !props.renderProjectTrigger ? "Project selection is unavailable in this session." : undefined);
  const placementReason = disabledReason ??
    (placementOptions.length === 0 ? "Execution locations are unavailable in this session." : undefined);
  const PlacementIcon = placement === "local" ? LaptopMinimal : Cloud;
  const labelFor = (value: Placement) => PLACEMENT_LABELS[value];

  return (
    <div role="group" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5" aria-label="Workspace and execution location">
      {placementReason ? <span id={placementReasonId} className="sr-only">{placementReason}</span> : null}
      <button
        ref={triggerRef}
        type="button"
        className={composerWorkspaceChipClass + " aria-expanded:bg-white/10 aria-expanded:text-zinc-100"}
        disabled={Boolean(placementReason)}
        title={placementReason ?? `Work in ${labelFor(placement)}`}
        aria-label={`Work in ${labelFor(placement)}`}
        aria-haspopup="menu"
        aria-expanded={menuVisible}
        aria-controls={isOpen ? menuId : undefined}
        aria-describedby={placementReason ? placementReasonId : undefined}
        onClick={() => isOpen ? closeMenu() : setOpenScope(scopeKey)}
        onKeyDown={(event) => {
          if (shouldIgnoreGlobalKeyDown(event.nativeEvent)) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpenScope(scopeKey);
          }
        }}
      >
        <PlacementIcon size={14} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 max-w-64 truncate">{placement === "cloud" && label ? label : labelFor(placement)}</span>
        <ChevronDown size={13} className="shrink-0 text-zinc-500" aria-hidden="true" />
      </button>
      <WorkspaceChipButton icon={Folder} label={project.label} actionLabel="Choose project" reason={projectReason}
        renderTrigger={props.renderProjectTrigger}
        onClick={props.renderProjectTrigger ? closeMenu : openProject} />
      {props.branchControl}
      {placement === "cloud" && props.onDestination && choice?.scope === environmentScope &&
        <CloudTaskAccess config={choice.config} checking={checkingAccess} open={showAccess}
          close={() => setAccessScope(undefined)} recheck={() => {
            setCheckingAccess(true);
            setAccessScope(environmentScope);
            setRunnerCheck(check => check + 1);
          }} />}
      {placement === "cloud" && props.projectless &&
        <small className="text-xs text-zinc-400">Chat only. Choose a project for files and commands.</small>}
      {isOpen && typeof document !== "undefined" ? createPortal(
        <div ref={panelRef} id={menuId} role="menu" aria-label="Work in" tabIndex={-1}
          className="lc-composer-picker fixed z-50 grid items-start gap-[4px] overflow-y-auto sm:grid-flow-col sm:auto-cols-fr" style={dialogOpen ? { display: "none" } : menuStyle} onKeyDown={handleMenuKeyDown}>
          <div className="ui-surface-popover min-w-0 p-1.5">
          <WorkspacePickerSearch label="Search locations" value={search} onChange={setSearch} />
          {placementOptions.filter(option => labelFor(option.value).toLowerCase().includes(search.trim().toLowerCase())).map((option) => {
            const selected = option.value === placement;
            const reason = option.unavailableReason ??
              (!selected && !props.onPlacementChange ? "This location is unavailable in this session." : undefined);
            const Icon = option.value === "local" ? LaptopMinimal : Cloud;
            return (
              <button key={option.value} type="button" role="menuitemradio" aria-checked={selected}
                disabled={Boolean(reason)} title={reason ?? (option.value === "local" ? props.localMachine?.name : undefined)}
                aria-haspopup={option.value === "cloud" && hasCloudMenu ? "menu" : undefined}
                aria-expanded={option.value === "cloud" && hasCloudMenu ? submenu : undefined}
                onPointerEnter={() => setSubmenu(option.value === "cloud" && !reason && hasCloudMenu)}
                onClick={() => {
                  if (option.value === "cloud" && hasCloudMenu) showCloud();
                  else selectPlacement(option.value);
                }}
                className={pickerRow + " aria-expanded:bg-white/10 disabled:cursor-not-allowed disabled:opacity-50"}>
                <Icon size={15} className="shrink-0 text-zinc-400" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate text-left">{labelFor(option.value)}
                  {option.value === "cloud" && hasCloudMenu && <span className="ml-1 text-xs text-zinc-400">{environments ? label ?? "Default environment" : "Choose project"}</span>}</span>
                {option.value === "cloud" && hasCloudMenu && <ChevronRight size={15} />}
                {selected && !(hasCloudMenu && option.value === "cloud") ? <Check size={15} className="shrink-0 text-zinc-300" aria-hidden="true" /> : null}
              </button>
            );
          })}
          {placement === "local" && props.onWorktrees && <>
            <div role="separator" className="my-1 border-t border-white/10" />
            <button type="button" role="menuitem" className={pickerRow}
              onClick={() => { closeMenu(); props.onWorktrees?.(); }}>
              <Folders size={15} /> Existing worktree <ChevronDown size={13} className="ml-auto -rotate-90" />
            </button>
            <button type="button" role="menuitemradio" aria-checked="true" className={pickerRow}
              onClick={closeMenu}><Folder size={15} /> Current checkout <Check size={15} className="ml-auto" /></button>
          </>}
          </div>
          {hasCloudMenu && submenu && <div className="ui-surface-popover min-w-0 p-1.5">
            {currentCloudProject && <div className="mx-2 mb-1 flex items-center gap-2 border-b border-white/10 py-2 text-sm text-zinc-400">
              <Folder size={14} className="shrink-0" /><span className="truncate">{currentCloudProject.label}</span>
            </div>}
            {environments ? <CloudEnvironments {...environments} onChanged={environmentTab?.refresh} onDialogOpen={() => setDialogOpen(true)} onLabel={(name, config) => {
              setChoice({ scope: environmentScope, name, config });
              props.onDestination?.(config?.checkoutAuthority ? config : undefined);
            }} menu={name => {
              if (name) {
                setChoice({ scope: environmentScope, name });
                if (placement === "local" && cloudProjects) {
                  closeMenu();
                  cloudProjects.onOpen(environments.project.workspaceId);
                  return;
                }
                if (placement === "local") return selectPlacement("cloud");
              }
              closeAndRestoreFocus();
            }} /> : cloudProjects && <div role="menu" aria-label="Cloud environments">
              <p className="px-2 py-2 text-sm text-zinc-400">{cloudProjects.loading ? "Loading Cloud projects…" : "Choose a Cloud project"}</p>
              {cloudProjects.items.map(item => <button key={item.id} type="button" role="menuitem" className={pickerRow}
                onClick={() => { closeMenu(); cloudProjects.onOpen(item.id); }}>
                <Folder size={15} /><span className="truncate">{item.label}</span>
              </button>)}
              <button type="button" role="menuitem" className={pickerRow}
                onClick={() => { closeMenu(); cloudProjects.onOpen(); }}>
                <Plus size={15} />Add Cloud project
              </button>
            </div>}
          </div>}
        </div>, document.body,
      ) : null}
    </div>
  );
}

function WorkspaceChipButton({ icon: Icon, label, actionLabel, reason, onClick, renderTrigger }: {
  icon: LucideIcon;
  label: string;
  actionLabel: string;
  reason: string | undefined;
  onClick?: () => void;
  renderTrigger?: ComposerWorkspaceBarProps["renderProjectTrigger"];
}): React.JSX.Element {
  const reasonId = useId();
  const trigger = (
    <button type="button" className={composerWorkspaceChipClass + " aria-expanded:bg-white/10 aria-expanded:text-zinc-100"} disabled={Boolean(reason)} title={reason ?? label}
      aria-label={`${actionLabel}: ${label}`} aria-describedby={reason ? reasonId : undefined} onClick={onClick}>
      <Icon size={14} className="shrink-0 text-zinc-400" aria-hidden="true" />
      <span className="min-w-0 max-w-64 truncate">{label}</span>
      <ChevronDown size={13} className="shrink-0 text-zinc-500" aria-hidden="true" />
    </button>
  );
  return (
    <>
      {reason ? <span id={reasonId} className="sr-only">{reason}</span> : null}
      {renderTrigger ? renderTrigger(trigger) : trigger}
    </>
  );
}
