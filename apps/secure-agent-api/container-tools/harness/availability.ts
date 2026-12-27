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

// Observations from the unprivileged status process, never launch grants.
export const CGROUP_V2_ACCESS = [
  "unobservable",
  "not_v2",
  "controls_inaccessible",
  "controls_accessible",
] as const;

export function cloudHarnessStatus(
  cgroupV2: (typeof CGROUP_V2_ACCESS)[number],
) {
  return { ...CLOUD_HARNESS_AVAILABILITY, cgroupV2 };
}
