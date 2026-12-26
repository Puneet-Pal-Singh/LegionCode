/** Both hosts use this gate. No UID-only or SDK cwd/env fallback is permitted. */
export const CLOUD_HARNESS_AVAILABILITY = Object.freeze({
  available: false as const,
  code: "cloud_harness_confinement_unavailable" as const,
  sandboxSdk: "1.0.3",
  sandboxImage:
    "sha256:fc1740c3cba26461f0ab1771287c84018ab2cca43a70ebb823087c85d780aaec",
  missingCapabilities: [
    "descendant_filesystem_and_git_metadata_confinement",
    "privileged_control_plane_endpoint_isolation",
    "process_tree_and_background_work_quiescence_proof",
  ] as const,
});

export class CloudHarnessUnavailableError extends Error {
  readonly code = CLOUD_HARNESS_AVAILABILITY.code;
  constructor() {
    super(CLOUD_HARNESS_AVAILABILITY.code);
    this.name = "CloudHarnessUnavailableError";
  }
}

export function assertCloudHarnessLaunchAvailable(): void {
  throw new CloudHarnessUnavailableError();
}
