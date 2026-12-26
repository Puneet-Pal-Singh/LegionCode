// Display only. This is never passed to a shell or used for permission checks.
function quoteArg(arg: string): string {
  if (/^[\w@%+=:,./-]+$/u.test(arg)) return arg;
  if (/[\p{Cc}\p{Cf}]/u.test(arg)) return JSON.stringify(arg).replace(/\p{Cf}/gu, c => "\\u{" + c.codePointAt(0)?.toString(16) + "}");
  return "'" + arg.replaceAll("'", "'\\''") + "'";
}

function savedInput(summary: string | null) {
  if (!summary?.startsWith("{")) return null;
  try {
    const input: unknown = JSON.parse(summary);
    return input && typeof input === "object" ? input as Record<string, unknown> : null;
  } catch {
    // Older summaries can end in the middle of an argument.
    return null;
  }
}

export function executablePresentation(
  input: Record<string, unknown> | null,
  summary: string | null,
) {
  const { executable, args, cwd } = input ?? savedInput(summary) ?? {};
  if (typeof executable !== "string" || !executable || executable.length > 4096 ||
      !Array.isArray(args) || args.length > 255 ||
      !args.every((arg): arg is string => typeof arg === "string" && arg.length <= 4096)) return {};
  const basename = executable.split("/").at(-1) || executable;
  const parts: string[] = [];
  let length = executable.length;
  for (const arg of args) {
    const part = quoteArg(arg);
    length += part.length + 1;
    if (length > 4096) {
      parts.push("…");
      break;
    }
    parts.push(part);
  }
  return {
    command: [quoteArg(executable), ...parts].join(" "),
    commandLabel: [quoteArg(basename), ...parts].join(" "),
    workingDirectory: typeof cwd === "string" && cwd !== "." ? quoteArg(cwd.slice(0, 500)) : undefined,
  };
}

// A display equivalent for service-backed Git operations. Keep these separate
// from the recorded shell command and never display credentials or authors.
export function gitCommandLabel(name: string | null, input: Record<string, unknown>): string | undefined {
  const branch = typeof input.branch === "string" && input.branch ? input.branch : undefined;
  const remote = typeof input.remote === "string" && /^[\w.-]+$/u.test(input.remote) ? input.remote : undefined;
  const files = Array.isArray(input.files) ? input.files : [];
  const paths = files.length ? ["--", ...files.slice(0, 200), ...(files.length > 200 ? ["…"] : [])] : [];
  let args: unknown[];
  switch (name) {
    case "git_status": return "git status";
    case "git_diff":
      args = ["diff", ...(input.staged === true ? ["--cached"] : []),
        ...(typeof input.path === "string" && input.path ? ["--", input.path] : [])];
      break;
    case "git_stage": args = ["add", ...paths]; break;
    case "git_commit":
      args = ["commit", "--only", ...(typeof input.message === "string" ? ["-m", input.message] : []), ...paths];
      break;
    case "git_pull":
    case "git_push": {
      const push = name === "git_push";
      args = push ? ["push", "-u"] : ["pull", "--ff-only"];
      args.push(remote ?? (input.remote ? "…" : "origin"));
      if (branch) args.push(push ? "HEAD:" + branch : branch);
      break;
    }
    case "git_branch_create":
    case "git_branch_switch":
      args = ["checkout", ...(name === "git_branch_create" ? ["-b"] : []), branch ?? "…"];
      break;
    default: return undefined;
  }
  return executablePresentation({ executable: "git", args }, null).commandLabel;
}
