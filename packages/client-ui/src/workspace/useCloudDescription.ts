import { createContext, useEffect, useState } from "react";
import type { CloudInspection, CloudInspectionResult } from "@repo/platform-protocol";
import type { DesktopStatus } from "./useCloudDesktop.js";
import type { RecoveryTarget } from "./privateRecoveryReader.js";

export type Inspect = (operation: CloudInspection) => Promise<CloudInspectionResult>;
export type Changes = Extract<CloudInspectionResult, { kind: "changes" }>;
export type Stats = Pick<Changes, "additions" | "deletions" | "branch" | "truncated">;
export type Controller = {
  recoveryTarget?: RecoveryTarget;
  sessionId?: string;
  turnId?: string | null;
  reviewDraft?: () => void;
  inspect: Inspect;
  repository: string;
  preview: boolean;
  show: (index: number | null, name: string, returnFocus?: HTMLElement) => void;
  stats: Record<number, Stats>;
  desktopStatus?: DesktopStatus | "closed";
  selected?: number | null;
};
export const InspectionContext = createContext<Controller | null>(null);

type Description = Extract<CloudInspectionResult, { kind: "describe" }>;

export function useDescription(inspect?: Inspect) {
  const [result, setResult] = useState<{ inspect: Inspect; data?: Description; failed: boolean }>();
  useEffect(() => {
    if (!inspect) return;
    let active = true;
    void inspect({ kind: "describe", details: true }).then(data => {
      if (data.kind !== "describe") throw new Error();
      if (active) setResult({ inspect, data, failed: false });
    }).catch(() => { if (active) setResult({ inspect, failed: true }); });
    return () => { active = false; };
  }, [inspect]);
  return result?.inspect === inspect ? result : undefined;
}
