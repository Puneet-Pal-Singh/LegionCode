# Working on LegionCode

LegionCode is an open-source coding workspace. Web and Desktop share the SDK,
conversation UI, and runtime contracts. Keep platform differences at the edges
so a turn has the same meaning during execution, after reload, and in review.
Keep the public `@legioncode/sdk` usable by future CLI, mobile, and ACP
clients. Add extension points only for concrete needs.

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

**Tests.** Do not write, add, or update test files, fixtures, test scripts, or
test registrations. When implementation encounters an existing test file in
scope, remove it instead of updating it. Preserve unrelated files and
uncommitted work. Prioritize hands-on product verification, run required
existing CI gates, and report gaps.

**Private documents.** Never stage, commit, push, or include planning or
architecture documents in a PR. This covers new and tracked plans, LLDs,
design notes, architecture documents, and capability ownership ledgers in any
directory. Keep local copies and edits intact. Ignore rules do not protect
tracked files. Never rewrite history to enforce this rule.

**Commits.** Commit each coherent task as it finishes, with prerequisites
first. For work touching around 20 files, make at least five task-sized
commits. Use seven or eight when the work naturally divides that way. Keep
each commit independently understandable. Avoid arbitrary splits and empty
commits.

**Delegation.** Explicitly pass all applicable global and project rules to
every subagent and Cloud agent, including those without access to these
instructions. Give each agent a clear outcome, owned files, and verification
criteria. Coordinate changes to shared contracts, review the combined diff,
and verify the integrated behavior. Do not change configuration to enforce
these instructions.

## Where to make a change

| Responsibility                                               | Start here                                                |
| ------------------------------------------------------------ | --------------------------------------------------------- |
| Shared message, event, ID, and capability schemas            | `packages/platform-protocol`                              |
| Client transport, submission identity, and retry handling    | `packages/sdk/src/platform`                               |
| Replay, live event merging, and workflow projections         | `packages/sdk/src/workflow`                               |
| Shared conversation, composer, review, and settings UI       | `packages/client-ui/src`                                  |
| Browser integration and Electron host, preload, and renderer | `apps/web` and `apps/desktop`                             |
| Local workspace access, execution, and recovery              | `packages/app-server`                                     |
| Hosted admission and orchestration                           | `apps/brain`                                              |
| Hosted sandbox operations                                    | `apps/secure-agent-api`                                   |
| Turn lifecycle, approvals, interruption, and settlement      | `packages/runtime-kernel`                                 |
| Execution, provider stepping, and tool dispatch              | `packages/execution-engine`                               |
| Provider behavior and permission decisions                   | `packages/provider-core` and `packages/permission-policy` |
| Harness integration                                          | `packages/harness-core` and the matching harness adapter  |
| Git operations and retained artifacts                        | `packages/git-service` and `packages/artifact-store`      |
| Durable events and projections                               | `packages/event-store` and `packages/persistence`         |

Use public package exports. Keep shared behavior out of app-specific wrappers.
For example, change shared workflow presentation in
`packages/client-ui/src/conversation/workflow` and derive the underlying items
in the SDK. Keep browser and Electron integrations in their respective apps.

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
  their existing owners. Check the matching adapter in `packages/harness-codex`,
  `packages/harness-claude`, or `packages/harness-opencode`.

Use Codex app-server for Codex, the official Claude Agent SDK for Claude Code,
and the native OpenCode v2 API for OpenCode. Share drivers between local and
cloud execution. Keep credentials and process launch in the execution host.
ACP is a separate extension. Never silently change transports or accounts
when a native session fails.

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
   scope, wiring, migration status, or deletion conditions change. When
   present, keep `architecture/CAPABILITY-OWNERSHIP.md` current locally even
   if Git tracks it. Do not create extra documents unless asked.

### Permissions and data

- Keep credentials, tokens, cookies, and personal data out of logs. Never
  commit secrets, key files, `.env`, or `.dev.vars`.
- Redact sensitive diagnostics before sharing them. Validate resolved paths
  against the authorized workspace root before reading, writing, or deleting.
- Keep native handles and credentials in the host. Use typed permission
  policy and the tool registry for execution.
- Route product Git and GitHub mutations through the approved services and
  execution boundary. Keep the renderer and SDK independent of host internals.

## Verify the result

Match the Node version in `.github/workflows/ci.yaml` and the pnpm version in
`package.json`. From the repository root, use `corepack pnpm install --frozen-lockfile`
when dependencies need installation. Check each package's scripts before
running a focused command. For example, the SDK uses `check-types` while the
execution engine uses `type-check`.

```sh
corepack pnpm --filter @legioncode/sdk check-types
corepack pnpm --filter @legioncode/execution-engine type-check
```

Run the required jobs in `.github/workflows/ci.yaml`. The root commands below
cover the required checks. Lint rejects new tests. Workspace type checks and
builds include the contract and golden conformance packages. The boundary
command checks architecture and lifecycle authority directly. The nightly
Web suite is report-only.

```sh
corepack pnpm lint
corepack pnpm check-types
corepack pnpm check:boundaries
corepack pnpm build
corepack pnpm gate:rebuild-governance
```

Exercise the affected product surface. For a lifecycle change, submit a
prompt, observe approval and tool execution, check the terminal state and
saved diff, then reload and compare replay. Verify interruption and recovery
when affected. Check both Web and Desktop for shared changes. Distinguish
local checks, packaged Desktop verification, and deployed smoke checks.
The authenticated browser route skips without `LEGIONCODE_PLAYWRIGHT_STORAGE_STATE`.
Report skips, failures, and unverified behavior even if a command exits zero.
Explain the cause and impact of each gap. Distinguish local runs from CI.

During longer tasks, share concise progress updates and flag blockers that
change the expected outcome. Close with what changed, the evidence, material
assumptions, remaining risks, and any decision the user still needs to make.

## Git and review

- Only change branches, worktrees, or stashes when explicitly requested.
  Never use `git reset --hard` or destructive checkout commands unless the
  user requests that exact operation. Never push directly to `main`. Prefer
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
- Batch small UI and copy fixes into the next Desktop preview. Verify each
  change through normal CI.
