import { z } from "zod";

const segment = z.string().regex(/^[A-Za-z0-9._-]{1,100}$/).refine(s => s !== "." && s !== "..");
const target = z.object({ owner: segment, repo: segment, number: z.number().int().safe().positive() }).strict();
const update = target.extend({
  title: z.string().trim().min(1).max(256).optional(),
  body: z.string().max(32768).optional(),
  base: z.string().trim().min(1).max(240).optional(),
  state: z.enum(["open", "closed"]).optional(),
}).refine(v => [v.title, v.body, v.base, v.state].some(value => value !== undefined), "Supply a field to update");
const merge = target.extend({
  expectedHeadSha: z.string().regex(/^[0-9a-f]{40}$/i).describe("Full SHA of the reviewed PR head"),
  mergeMethod: z.enum(["merge", "squash", "rebase"]),
});

export const pullRequestSchemas = { github_pr_update: update, github_pr_merge: merge, github_pr_attach: target };
type Name = keyof typeof pullRequestSchemas;
export type PullRequestInputs = { [K in Name]: z.infer<typeof pullRequestSchemas[K]> };
export type PullRequestCommand = { [K in Name]: PullRequestInputs[K] & { action: K } }[Name];
export type PullRequestPort = (command: PullRequestCommand, signal: AbortSignal) => Promise<string>;
export const isPullRequestTool = (name: string): name is Name => Object.hasOwn(pullRequestSchemas, name);

export function parsePullRequestCommand(action: string, input: unknown): PullRequestCommand {
  switch (action) {
    case "github_pr_attach": return { action, ...target.parse(input) };
    case "github_pr_update": return { action, ...update.parse(input) };
    case "github_pr_merge": return { action, ...merge.parse(input) };
    default: throw new Error("Unknown pull request action");
  }
}

export const pullRequestTools = [
  { id: "github_pr_update", title: "Update pull request", description: "Update an existing GitHub PR title, body, base branch or open/closed state. Only include fields to change." },
  { id: "github_pr_merge", title: "Merge pull request", description: "Merge a reviewed GitHub PR only when requested. Verify the head SHA and checks first. If unconfirmed, inspect GitHub before retrying." },
  { id: "github_pr_attach", title: "Attach artifact", description: "Verify and attach a GitHub pull request as a linked artifact in this chat. Returns the current head SHA. Does not modify GitHub." },
] as const;
export const pullRequestCapabilities = ["github", "network", "approval"] as const;
