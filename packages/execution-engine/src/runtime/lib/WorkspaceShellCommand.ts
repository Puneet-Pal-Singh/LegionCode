import { validateSafePath } from "../agents/validation.js";

// Keep the command literal. Parsing cd, ls or cat with regular expressions can
// discard flags, pipelines or a failing directory change before a mutation.
// The execution owner enforces confinement for the shell and its children.
export function validateShellCwd(cwd?: string): void {
  if (cwd === undefined || cwd === ".") return;
  validateSafePath(cwd);
  if (cwd.includes("\0") || cwd.split("/").includes("..")) {
    throw new Error("Shell cwd must be a workspace-relative directory");
  }
}
