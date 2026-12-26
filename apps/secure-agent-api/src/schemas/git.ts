import { ToolDefinition } from "../interfaces/types";

export const GitTools: ToolDefinition[] = [
  {
    name: "git_clone",
    description: "Clone a GitHub repository (public or private with token).",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Repository HTTPS URL" },
        token: {
          type: "string",
          description: "Optional GitHub access token for private repos",
        },
      },
      required: ["url"],
    },
  },
  {
    name: "git_diff",
    description:
      "View changes made to the codebase. Essential before committing.",
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Optional repository-relative file" },
        staged: { type: "boolean", description: "Compare index to HEAD" },
        compact: { type: "boolean", description: "Return a unified patch with three context lines" },
      },
      required: [],
    },
  },
  {
    name: "git_stage",
    description: "Stage explicit files for commit. File paths are required.",
    parameters: {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string" },
          description: "Array of explicit repo-relative file paths to stage",
        },
      },
      required: ["files"],
    },
  },
  {
    name: "git_commit",
    description:
      "Commit only fully staged files. Review git_diff with staged=true first. Selected files with unstaged edits are rejected.",
    parameters: {
      type: "object",
      properties: {
        message: { type: "string" },
        files: {
          type: "array",
          items: { type: "string" },
          minItems: 1,
          uniqueItems: true,
          description: "Exact repository-relative paths to staged files, including staged deletions.",
        },
      },
      required: ["message", "files"],
    },
  },
  {
    name: "git_push",
    description: "Push committed changes to the explicit working branch.",
    parameters: {
      type: "object",
      properties: {
        remote: {
          type: "string",
          description: "Remote name (default: origin)",
        },
        branch: {
          type: "string",
          description: "Explicit working branch name to push",
        },
      },
      required: ["branch"],
    },
  },
  {
    name: "git_pull",
    description: "Pull latest changes from remote repository.",
    parameters: {
      type: "object",
      properties: {
        remote: {
          type: "string",
          description: "Remote name (default: origin)",
        },
        branch: {
          type: "string",
          description: "Branch name (default: current)",
        },
      },
      required: [],
    },
  },
  {
    name: "git_fetch",
    description: "Fetch latest refs from remote without merging.",
    parameters: {
      type: "object",
      properties: {
        remote: {
          type: "string",
          description: "Remote name (default: origin)",
        },
      },
      required: [],
    },
  },
  {
    name: "git_branch_create",
    description: "Create and switch to a new branch.",
    parameters: {
      type: "object",
      properties: {
        branch: { type: "string", description: "Name of the new branch" },
      },
      required: ["branch"],
    },
  },
  {
    name: "git_branch_switch",
    description: "Switch to an existing branch.",
    parameters: {
      type: "object",
      properties: {
        branch: {
          type: "string",
          description: "Name of the branch to switch to",
        },
      },
      required: ["branch"],
    },
  },
  {
    name: "git_branch_list",
    description: "List all local and remote branches.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "git_status",
    description:
      "Show current repository status including staged/unstaged changes.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "git_unstage",
    description: "Unstage explicit files while preserving workspace changes.",
    parameters: {
      type: "object",
      properties: {
        files: {
          type: "array",
          items: { type: "string" },
          description: "Repository-relative files to unstage",
        },
      },
      required: ["files"],
    },
  },
  {
    name: "git_worktree_snapshot",
    description: "Capture the current worktree as an immutable Git tree.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
    },
  },
  {
    name: "git_patch_capture",
    description: "Capture uncommitted workspace changes as a binary git patch.",
    parameters: {
      type: "object",
      properties: {
        baselineTree: { type: "string" },
        files: { type: "array", items: { type: "string" } },
      },
      required: [],
    },
  },
  {
    name: "git_patch_apply",
    description: "Apply an explicitly supplied binary git patch.",
    parameters: {
      type: "object",
      properties: {
        patch: { type: "string", description: "Git patch payload" },
        dryRun: {
          type: "boolean",
          description: "When true, validate the patch without applying it",
        },
      },
      required: ["patch"],
    },
  },
];
