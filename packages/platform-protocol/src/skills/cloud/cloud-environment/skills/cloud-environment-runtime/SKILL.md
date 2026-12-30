---
name: cloud-environment-runtime
description: Diagnose Cloud checkout, dependency, startup, preview, access and publication problems in the current environment.
---

## Identify the active checkout

Use the attached environment, current permissions and saved Start skill. Check the pinned repositories, working directory and available execution mode. A saved draft, a published snapshot and the checkout attached to a chat can all differ. Use supplied revision evidence and inspect Git only when the task or a discrepancy calls for it.

## Run or diagnose

Read the relevant manifest and lockfile before choosing commands. Reuse installed dependencies. Check whether shell changes persist across calls and whether the current runtime has network, preview and desktop access. Keep temporary work inside the allowed workspace. Honor repository instructions and preserve user changes.

Separate an installation failure from a missing runtime setting or blocked connection. Identify required variable names without printing values. Keep credentials, repository grants and network policy unchanged unless explicitly authorized. Verify a local listener separately from a shared preview.

## Recover publication

If the checkout advanced, preserve the draft and revalidate against the intended revision before publication. For a lost response, first check the published snapshot identity. Avoid repeating a build that already succeeded. Report the actual command, result and any unverified workflow. Do not infer success from a previous publication.
