# @legioncode/execution-engine

Execution runtime package for LegionCode.

## What It Is

`@legioncode/execution-engine` is the runtime orchestration layer that turns a
chat request into a bounded execution loop. It is the package that:

- tracks `runId`-scoped execution state,
- decides when to continue or stop a run,
- records tool lifecycle and recovery metadata,
- builds the runtime context passed to the coding agent,
- coordinates the canonical tool surface used by Brain and the web app.

It is not the sandbox itself and it is not the GitHub API client. It is the
runtime coordinator that sits between planning, tool selection, and execution.

## What It Contains

Two layers are exported:

- Core engine package APIs (`types`, `core`, `tools`, `events`, `observability`, `artifacts`, `pricing`, `cost`).
- Extracted Brain runtime surface under `runtime`:
  - `engine`
  - `run`
  - `task`
  - `state`
  - `orchestration`
  - `planner`
  - `agents`
  - `llm`
  - `cost`

The runtime folder contains the pieces that matter most for day-to-day agent
execution:

- `engine/`: run lifecycle, continuation, recovery, and bounded tool loop
- `agents/`: runtime-facing agent wrappers and task routing
- `contracts/`: canonical tool definitions and validation
- `events/`: activity projection and tool lifecycle event shaping
- `lib/`: execution helpers such as tool presentation and shell normalization
- `run/` and `task/`: persistence entities and repositories

## How It Differs From Shell

There are two different layers in the overall system:

1. `execution-engine`
   This package decides what action should run and records what happened.

2. shell execution
   Shell is only one possible tool path used to run a generic command inside the
   workspace.

That means shell is a tool, but `execution-engine` is the orchestration system
around the tools.

In practice:

- `execution-engine` owns continuation, recovery, activity metadata, and tool
  contracts.
- Shell runs commands in the selected workspace, including Git when available.

## Git commands and structured actions

The model can choose Git through Bash, an available executable tool, or a
structured Git action. It must respect the selected workspace, shell access,
approval mode and any user restrictions. A shell request stays a command
through dispatch and replay. It receives no implicit GitHub credentials.

For example, the model can use `git diff --cached` for inspection or
`git_status` when structured branch and file information is useful. The
agent loop does not insert a status call before stage, commit or push.
An authorized push can target commits made before this run. Checkout
validation, change snapshots and publication checks have separate purposes.

The direct loop reviews potentially mutating Git shell commands with the
full command and working directory. Structured stage and commit tools
require explicit paths. GitHub integrations handle authenticated API calls.

## Why Continuation Reliability Depends on This

When Git runs through the dedicated path, the runtime can persist structured
state such as:

- which files were already changed,
- which git steps already succeeded,
- which branch is the active branch for the resumed workspace,
- what the last failed git step actually was.

That is what allows a short follow-up like `continue?` to resume correctly
without rewriting files or guessing at shell commands.

## Import Surface

```ts
import * as ExecutionEngine from "@legioncode/execution-engine";
import { RunEngine, RunRepository, TaskRepository } from "@legioncode/execution-engine/runtime";
```

Brain compatibility wrappers now re-export from `@legioncode/execution-engine/runtime`.

## Development Commands

```bash
pnpm --filter @legioncode/execution-engine type-check
pnpm --filter @legioncode/execution-engine test
pnpm --filter @legioncode/execution-engine build
```

## Extraction Notes (Phase 3.2)

- Runtime modules were moved from `apps/brain/src/core/*` into `packages/execution-engine/src/runtime/*`.
- Migration is extraction-first (move/import rewiring), not rewrite-first.
- Package runtime exports are the intended stable boundary for Phase 4.

## Provider Adapter Boundary

Provider-specific behavior must stay in `src/adapters/*`. Runtime modules under
`src/runtime/*` may only consume provider-neutral contracts.

### Adapter Onboarding (Repeatable Path)

1. Implement a new adapter in `src/adapters/<ProviderName>Adapter.ts` that
   satisfies `ModelProvider`.
2. Register it via `ProviderAdapterRegistry` (from `src/adapters`) using a
   stable lowercase provider id (for example `openai`, `anthropic`, `groq`).
3. Expose adapter metadata through provider-neutral interfaces only
   (`ModelProvider`, registry descriptors), not provider SDK types.
4. Add or update unit/integration tests for the adapter behavior.
5. Run the boundary guard test to verify runtime isolation:
   `pnpm --filter @legioncode/execution-engine test -- tests/unit/runtime-adapter-boundary.test.ts`
