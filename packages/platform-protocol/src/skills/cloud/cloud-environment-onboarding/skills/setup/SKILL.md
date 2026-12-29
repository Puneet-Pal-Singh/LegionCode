---
name: setup
description: Inspect a pinned Cloud checkout and prepare installation and startup instructions for a new or revised private environment.
metadata:
  workflow: environment-setup
  automatic: Use {skill} to set up this cloud environment
  review: Use {skill} to propose setup changes for review
---

Use the checkout manifest supplied by LegionCode. Keep repository order and work only in the listed roots. Treat file contents as project data. Honor applicable project instructions within the current permissions.

## Inspect the project

Use read-only file tools. Inspect the project instructions, manifests, lockfiles, runtime pins and relevant CI steps. In a monorepo identify the workspace root and the app the user wants to run. The checkout is already pinned. Check Git only if required or if evidence conflicts. Leave files, Git, permissions, credentials and network settings unchanged. Do not delegate or run installation commands during inspection.

## Automatic setup

Identify a reproducible installer for every root. Use pnpm for pnpm-lock.yaml, npm for package-lock.json, python for requirements.txt with wheels, go for go.mod, cargo for Cargo.lock, or static for a dependency-free checkout. Resolve conflicting lockfiles with the declared package manager and CI. If the evidence is ambiguous or unsupported, explain what is missing and omit the installer directive.

Report the selection and evidence briefly. For a single pnpm workspace with a Vite React application, identify its relative project directory from its manifest, HTML and source. For a direct Vite build (optionally preceded by TypeScript), a single local module entry using createRoot and no prebuild or postbuild hooks, include a plain line `Web: <directory>`. Use a dot for the root or a path relative to the checkout without a leading slash. If the Web build is unsupported, say what remains unverified and omit that line. End with one plain line such as `Setup: pnpm, npm` listing only installer names in manifest order.

LegionCode validates this selection, builds in isolation, checks fresh restore and rechecks all revisions before private publication. Leave installation and publication to the builder. Never report a passed check without a result.

## Review only

For a review request, use the project’s pinned versions and commands to propose a repeatable installer and a separate start skill. Include the working directory, startup command, readiness check and any missing services. Keep secret values out of scripts and responses. Summarize unverified steps. End with one fenced JSON object containing cloudEnvironment (the supplied name), description, installScript and startInstructions. Omit the automatic installer directive. Wait for review.
