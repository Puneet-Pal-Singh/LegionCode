import { createContext, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HostedWorkspaceConfiguration } from "@legioncode/sdk";
import type { EnvironmentProject, EnvironmentTabOptions } from "./CloudEnvironments.js";

export type Target = NonNullable<EnvironmentTabOptions["initial"]>;
type Open = (target: Target) => boolean;
type Panel = { scope: string; id: string; dirty: boolean; failed: boolean; operation?: string; publishingSince?: number };
type Setup = { scope: string; id: string; config: HostedWorkspaceConfiguration; revisions?: readonly string[]; phase?: string; publishingSince?: number };
type Controller = {
  setup?: Setup;
  setSetup: (value?: Setup) => void;
  visible: boolean;
  setVisible: (visible: boolean) => void;
  panel?: Panel;
  setPanel: (panel?: Panel) => void;
  publish: { current: (() => void) | null };
  project: EnvironmentProject;
  register: (open: Open) => () => void;
  open: Open;
  revision: number;
  refresh: () => void;
};
export const EnvironmentTabContext = createContext<Controller | null>(null);

export function useEnvironmentController(project: EnvironmentProject | undefined, show?: () => void) {
  const [setup, setSetup] = useState<Setup>();
  const [visible, setVisible] = useState(false);
  const [panel, setPanel] = useState<Panel>();
  const publish = useRef<(() => void) | null>(null);
  const opener = useRef<Open | null>(null);
  const [revision, setRevision] = useState(0);
  const register = useCallback((open: Open) => {
    opener.current = open;
    return () => { if (opener.current === open) opener.current = null; };
  }, []);
  const refresh = useCallback(() => setRevision(value => value + 1), []);
  return project && show ? {
    setup: setup?.scope === project.scopeKey ? setup : undefined, setSetup,
    project, visible, setVisible, register, revision, refresh, publish, setPanel, panel: panel?.scope === project.scopeKey ? panel : undefined,
    open: (target: Target) => {
      if (!opener.current?.(target)) return false;
      show();
      return true;
    },
  } : null;
}

export function useLiveSetup(environmentTab: Controller | null, project: EnvironmentProject,
  sessionId: string | undefined, setupId: string | undefined, config: HostedWorkspaceConfiguration | undefined,
  operation: string | undefined, snapshotId: string | null | undefined, revisions: readonly string[] | undefined,
  publishingSince: number | undefined, automatic?: { id: string; workspaceId: string }) {
  // Follow only the setup initiated here. A historical chat must never take
  // focus, and closing the tab during a build should keep it closed.
  const opened = useRef<string | undefined>(undefined);
  const panel = environmentTab?.panel;
  const setSetup = environmentTab?.setSetup;
  const phase = operation ?? (automatic ? "inspect" : undefined);
  useLayoutEffect(() => {
    if (!setSetup || !config || !setupId || !sessionId) return;
    setSetup({ scope: project.scopeKey, id: setupId, config, revisions, phase, publishingSince });
    return () => setSetup(undefined);
  }, [setSetup, config, revisions, setupId, sessionId, project.scopeKey, phase, publishingSince]);
  useEffect(() => {
    if (!automatic || !environmentTab || !sessionId || opened.current === sessionId ||
        automatic.workspaceId !== project.workspaceId || automatic.id !== setupId || panel?.dirty ||
        panel?.operation || !snapshotId || window.matchMedia("(max-width: 1023px)").matches) return;
    if (environmentTab.open({ setupId, setupChat: true, useProjectDefault: false,
      pin: { sessionId, snapshotId } })) opened.current = sessionId;
  });
}
