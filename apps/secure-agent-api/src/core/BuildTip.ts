import { z } from "zod";

const commit = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const observation = z.object({
  gitAvailable: z.literal(true), headSha: commit, branch: z.string(),
  repoIdentity: z.string().min(1),
}).passthrough();

export interface BuildTip {
  proof: string;
  base: string;
  branch: string;
  head: string;
}

export function buildTipKey(sessionId: string) {
  return "build-tip:" + sessionId;
}

// Only the authenticated ordinary Build observation supplies the pinned base.
// Losing storage can never promote a descendant to a new root of trust.
export function observeBuildTip(storage: DurableObjectStorage, sessionId: string, proof: string,
  root: string, baseCommitSha: unknown, output: string) {
  const base = commit.parse(baseCommitSha);
  const value = observation.parse(JSON.parse(output));
  const { headSha, branch } = value;
  const checkout = /^\/home\/sandbox\/checkouts\/([^/]+)$/.exec(root);
  if (!checkout || branch !== "task/" + checkout[1]) throw new Error("Build branch changed");
  const key = buildTipKey(sessionId);
  storage.transactionSync(() => {
    const tip = storage.kv.get<BuildTip>(key);
    if (tip ? tip.proof !== proof || tip.base !== base || tip.branch !== branch || tip.head !== headSha
      : headSha !== base) throw new Error("Build HEAD has no matching approval");
    if (!tip) storage.kv.put(key, { proof, base, branch, head: base });
  });
  return JSON.stringify({ ...value, approvedBuildBase: base });
}
