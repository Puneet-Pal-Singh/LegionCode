import type { CloudInspectionResult } from "@repo/platform-protocol";

type Description = Extract<CloudInspectionResult, { kind: "describe" }>;

export function cloudInspectionAccess(data: Description | undefined, preview: boolean, failed: boolean) {
  const unavailable = failed ? "Could not verify checkout access."
    : !data ? "Checking checkout access…"
    : data.changesOnly ? "This isolated checkout supports Changes only."
    : preview && !data.snapshotId ? "Start a Cloud task or prepare a setup preview."
    : undefined;
  const ports = unavailable ? [] : [...new Set(data?.ports)];
  return {
    desktop: unavailable,
    ssh: unavailable ?? (preview ? "SSH requires a Cloud run."
      : data?.ssh === true ? undefined : "SSH access or the gateway is unavailable for this checkout."),
    ports,
    http: unavailable ?? (ports.length ? undefined : "No HTTP ports are enabled for this checkout."),
  };
}

export type CloudInspectionAccess = ReturnType<typeof cloudInspectionAccess>;
