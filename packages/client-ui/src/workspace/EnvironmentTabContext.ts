import { createContext, useCallback, useRef, useState } from "react";
import type { EnvironmentProject, EnvironmentTabOptions } from "./CloudEnvironments.js";

export type Target = NonNullable<EnvironmentTabOptions["initial"]>;
type Open = (target: Target) => boolean;
type Panel = { scope: string; id: string; dirty: boolean; operation?: string };
type Controller = {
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
    project, register, revision, refresh, publish, setPanel, panel: panel?.scope === project.scopeKey ? panel : undefined,
    open: (target: Target) => {
      if (!opener.current?.(target)) return false;
      show();
      return true;
    },
  } : null;
}
