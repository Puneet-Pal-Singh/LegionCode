# Working on LegionCode

LegionCode is an open-source coding workspace. This checkout runs Web
against a hosted runtime. It uses `@repo/platform-client-sdk` for client
contracts and projections. Keep the public SDK, Desktop, CLI, mobile, and
ACP clients in mind when changing those contracts. Add extension points
only for concrete needs.

## Start in the right checkout

- Confirm the repository root with `git rev-parse --show-toplevel`. Check
  `git status --short --branch` and inspect the relevant diff before editing.
  Preserve unrelated changes, including staged files and untracked work.
- Check the package manifests and active imports here. Other LegionCode
  checkouts may use different SDK names, UI locations, and build commands.
- Carry authorized work through verification and delivery. Resolve routine
  questions from the checkout. Ask only when a decision, missing information,
  or new permission blocks progress. Reuse approvals already given.
- For a designated plan, read the plan and its low-level design (LLD). Identify
  the user action, expected result, and how to verify it in the product.
- For changes to shared behavior, trace the request from the client through
  the owner that makes the decision, then back through persistence and replay.
  Check existing local ownership notes when available. If ownership is unclear,
  trace the active callers and implementations before adding code.
- Use the matching procedure under `.agents/skills/`. The repository provides
  `git-workflow`, `pr-workflow`, `quality-gates`, and `security`. Check available
  tools and package scripts in this checkout.

## Rules for every task

### Do not add or maintain test files

- Do not write, update, or add test files, fixtures, test scripts, or test
  registrations.
- When implementation encounters an existing test file in scope, remove it
  instead of updating it. Preserve unrelated files and uncommitted work.
- Prioritize production behavior and hands-on product verification. Run
  required existing CI gates and report verification gaps.
- Pass these instructions explicitly to every subagent and Cloud agent.

### Keep plans and architecture documents local

- Never stage, commit, push, or include planning or architecture documents in a
  pull request. This applies to new and already tracked documents, including
  plans, LLDs, design notes, architecture documents and capability-ownership
  ledgers, wherever they are stored.
- Keep these documents and their updates local. Do not delete local copies or
  rewrite Git history to enforce this rule.
- Before every commit, inspect the staged paths and diff. Before merging a PR,
  inspect its changed paths and exclude planning/architecture document changes
  from the PR while preserving local copies. Ignore rules alone do not protect
  already tracked files.
- Apply this rule to all delegated work. Explicitly pass it to every subagent
  and Cloud agent, including agents that cannot read this global file.
- Do not modify configuration files to install or enforce these rules.

### Commit small tasks separately

- Commit each coherent task separately as it is completed. Keep each commit
  independently understandable and order commits so prerequisites come first.
- For changes touching around 20 files, make at least five task-sized commits.
  Use seven or eight when the work naturally breaks into that many tasks.
- Group by the work being done. Avoid arbitrary file splits and empty commits.
- Pass this rule explicitly to every subagent and Cloud agent.

### Coordinate delegated work

Pass the remaining global and project rules along with the three rules above.
Give each agent a clear outcome, owned files, and verification criteria.
Coordinate changes to shared contracts, review the combined diff, and verify
the integrated behavior.

## Where to make a change

| Responsibility                                          | Start here                                                |
| ------------------------------------------------------- | --------------------------------------------------------- |
| Shared message, event, ID, and capability schemas       | `packages/platform-protocol`                              |
| Client transport, lifecycle ordering, and continuation  | `packages/platform-client-sdk/src/platform`               |
| Workflow projections and activity grouping              | `packages/platform-client-sdk/src/workflow`               |
| Provider connections and transport                      | `packages/platform-client-sdk/src/providers`              |
| Browser integration and chat UI                         | `apps/web/src/components/chat` and `apps/web/src/hooks`   |
| Hosted admission and orchestration                      | `apps/brain`                                              |
| Hosted sandbox operations                               | `apps/secure-agent-api`                                   |
| Turn lifecycle, approvals, interruption, and settlement | `packages/runtime-kernel`                                 |
| Execution, provider stepping, and tool dispatch         | `packages/execution-engine`                               |
| Provider behavior and permission decisions              | `packages/provider-core` and `packages/permission-policy` |
| Git operations and retained artifacts                   | `packages/git-service` and `packages/artifact-store`      |
| Durable events and projections                          | `packages/event-store` and `packages/persistence`         |

Use public package exports. Keep presentation in
`apps/web/src/components/chat/workflow` and shared derivation in the SDK.
Check the live imports before moving a responsibility. A directory alone
does not establish that a feature is wired into the product.

## Preserve the lifecycle

- Keep workspace, thread or session, turn, run, attempt, and tool call IDs
  distinct. A retry of an unconfirmed submission must preserve its identity.
  Check that receipts match the original request before clearing a draft or
  advancing a queue. Keep unsaved edits intact.
- The runtime produces canonical lifecycle events. Use one append path for
  durable history and live delivery. Verify that reconnecting or reloading
  yields the same ordered state without duplicating items.
- Clients render SDK projections. Summaries, activity, and workflow timelines
  are derived views. Never infer execution state from provider text, tool
  names, paths, or shell commands. Reserve localStorage for preferences and
  disposable caches.
- Model approval requests, decisions, and settlement as typed events. Stop
  sends a runtime command. Failed, cancelled, interrupted, timed-out, and
  successful turns all need explicit terminal settlement.
- Review completed turns from their saved artifacts and diffs. Later workspace
  edits must never change a historical review. Keep live Git status separate.
- Keep provider selection and model availability in the relevant catalog and
  provider services. Harness adapters translate external events into the shared
  contract. Keep lifecycle, approvals, persistence, and Git decisions with
  their existing owners.

## Implement a complete change

1. Name the responsibility and its single owner. Identify active producers,
   consumers, projections, and fallbacks. If the design is unclear, compare
   relevant patterns in Codex, OpenCode, or T3 Code against LegionCode's
   contracts.
2. Preserve useful behavior through a narrow, typed interface. Validate
   external inputs with protocol schemas or Zod. Narrow `unknown`, use existing
   ID types, and represent lifecycle states with discriminated unions.
3. Wire the change through the actual product path and migrate every active
   consumer. When a large module mixes responsibilities, extract the part
   being changed. Keep orchestration out of React renderers and controllers.
   Keep runtime producers independent of UI code and SDK projections.
   Prefer small collaborators and explicit errors over silent recovery.
4. Remove competing owners and obsolete paths once their replacements work.
   Default to forward-only behavior. Add compatibility only when explicitly
   requested. Document any temporary path's owner, reason, replacement,
   deletion trigger, and the existing check that proves removal is safe.
5. Fix blockers on the agreed acceptance path at their source. A refresh,
   manual repair, or lucky retry is insufficient evidence. Record unrelated
   failures separately with reproduction steps and the responsible area.
6. Update existing local plans, LLDs, ownership notes, and issue trackers when
   scope, wiring, migration status, or deletion conditions change. Keep
   private findings in `local/`. Do not create extra documents unless asked.

When ownership, wiring, migration state, or a deletion trigger changes, update
`architecture/CAPABILITY-OWNERSHIP.md` locally. Keep the ledger out of Git
staging, commits, pushes, and PRs.

### Permissions and data

- Keep credentials, tokens, cookies, and personal data out of logs. Never
  commit secrets, key files, `.env`, or `.dev.vars`.
- Redact sensitive diagnostics before sharing them. Validate resolved paths
  against the authorized workspace root before reading, writing, or deleting.
- Keep native handles and credentials in the host. Use typed permission
  policy and the tool registry for execution.
- Route product Git and GitHub mutations through the approved services and
  execution boundary. Keep Web and the SDK independent of host internals.

## Verify the result

Match the Node version in `.github/workflows/ci.yaml` and the pnpm version in
`package.json`. From the repository root, use `corepack pnpm install --frozen-lockfile`
when dependencies need installation. Check each package's scripts before
running a focused command. For example, the SDK uses `check-types` while the
execution engine uses `type-check`.

```sh
corepack pnpm --filter @repo/platform-client-sdk check-types
corepack pnpm --filter @legioncode/web check-types
corepack pnpm --filter @legioncode/brain check-types
corepack pnpm --filter @legioncode/execution-engine type-check
```

Run the required jobs in `.github/workflows/ci.yaml`. The root commands below
cover the main steps. The boundary job also runs the focused package suites
listed in the workflow. Build before running runtime conformance.

```sh
corepack pnpm lint
corepack pnpm check-types
corepack pnpm check:boundaries
corepack pnpm build
corepack pnpm gate:runtime-conformance
corepack pnpm gate:contract-conformance
corepack pnpm gate:capability-preservation
corepack pnpm gate:rebuild-governance
corepack pnpm gate:golden-repo-to-pr
```

Exercise the affected product surface. For a lifecycle change, submit a
prompt, observe approval and tool execution, check the terminal state and
saved diff, then reload and compare replay. Verify interruption and recovery
when affected. Exercise the Web workflow against the affected backend.
Distinguish local checks from deployed smoke checks.
The authenticated browser route skips without `LEGIONCODE_PLAYWRIGHT_STORAGE_STATE`.
Report skips, failures, and unverified behavior even if a command exits zero.
Explain the cause and impact of each gap. Distinguish local runs from CI.

During longer tasks, share concise progress updates and flag blockers that
change the expected outcome. Close with what changed, the evidence, material
assumptions, remaining risks, and any decision the user still needs to make.

## Git and review

- Only change branches, worktrees, or stashes when explicitly requested.
  Never use `git reset --hard` or destructive checkout commands unless the
  user requests that exact operation. Keep `main` merge-only. Prefer
  merging on shared or reviewed branches. Rebase only private, unpushed work.
- Keep worktrees outside the repo. Exclude nested worktrees, dependencies,
  caches, and generated output from scans.
- Stage exact paths or selected hunks when a file contains unrelated edits.
  Never use `git add .` or `git add -A`. Before every commit inspect both
  `git diff --cached --name-status` and `git diff --cached`.
  Exclude unrelated changes and all planning and architecture documents.
  Use conventional messages such as `fix(sdk): preserve retry identity`.
- Use `.github/pull_request_template.md`. Describe the objective, changes,
  verification, risks, and recovery steps. For shared behavior, identify the
  owner, migrated producers and consumers, removed behavior, replacement,
  and any retained fallback. Omit private identifiers, links, and paths.
- Before merging, inspect the full PR file list and diff. Exclude all planning
  and architecture changes while preserving local copies. Confirm scope,
  required checks, review resolution, and mergeability.

### Preview Releases

Bundle small UI and copy fixes with other completed work in the next Desktop
preview. Use regular CI to verify individual changes and publish the preview
once the batch is ready.
