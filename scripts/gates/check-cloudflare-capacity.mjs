import {
  readJsonc,
  sandboxCapacity,
} from "../local-dev/local-wrangler-config.mjs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "../..");

const brain = readJsonc(resolve(root, "apps/brain/wrangler.production.jsonc"));
const secureApi = readJsonc(
  resolve(root, "apps/secure-agent-api/wrangler.production.jsonc"),
);

const admission = positiveInt(
  brain.vars?.CLOUDFLARE_SANDBOX_MAX_CONCURRENT_RUNS,
  "Brain CLOUDFLARE_SANDBOX_MAX_CONCURRENT_RUNS",
);
const perUser = positiveInt(
  brain.vars?.ACTIVE_EXPENSIVE_RUNS_PER_USER_MAX,
  "Brain ACTIVE_EXPENSIVE_RUNS_PER_USER_MAX",
);
const perWorkspace = positiveInt(
  brain.vars?.ACTIVE_EXPENSIVE_RUNS_PER_WORKSPACE_MAX,
  "Brain ACTIVE_EXPENSIVE_RUNS_PER_WORKSPACE_MAX",
);
const physical = positiveInt(
  sandboxCapacity(secureApi),
  "Secure API native sandbox capacity (SANDBOX_MAX_INSTANCES)",
);

if (admission !== 3 || perUser !== 3 || perWorkspace !== 3) {
  throw new Error(
    `Parallel chat admission must be exactly three globally, per user, and per workspace; received global=${admission}, user=${perUser}, workspace=${perWorkspace}.`,
  );
}

if (admission >= physical) {
  throw new Error(
    `Cloudflare admission (${admission}) must remain below deployed sandbox capacity (${physical}) to preserve recovery headroom.`,
  );
}

console.log(
  `Cloudflare capacity contract: admission=${admission}, per_user=${perUser}, per_workspace=${perWorkspace}, sandbox_capacity=${physical}`,
);

function positiveInt(value, label) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive integer.`);
  }
  return parsed;
}
