import type { GitCommandExecutor } from "./executor.js";

export type GitProjectSource =
  | { readonly kind: "new" }
  | { readonly kind: "clone"; readonly url: string };

/** Initializes a fresh, explicitly chosen destination before a workspace grant exists. */
export async function provisionGitProject(
  input: { readonly source: GitProjectSource; readonly destination: string; readonly template: string },
  executor: GitCommandExecutor,
): Promise<void> {
  const { source, destination, template } = input;
  const args = source.kind === "new"
    ? ["init", "--quiet", `--template=${template}`, "--", destination]
    : [
        "-c", "protocol.allow=never",
        "-c", "protocol.https.allow=always",
        "-c", "http.followRedirects=false",
        "clone", "--quiet", "--no-recurse-submodules", `--template=${template}`,
        "--", readHttpsCloneUrl(source.url), destination,
      ];
  const result = await executor.execute({ cwd: template, args, timeoutMs: 90_000 });
  if (result.exitCode !== 0) {
    throw new Error(source.kind === "new" ? "Git could not initialize the new project." : "Git could not clone the repository.");
  }
}

function readHttpsCloneUrl(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password ||
      url.search || url.hash || url.pathname === "/") {
    throw new Error("Enter an HTTPS Git URL without credentials, query parameters, or a fragment.");
  }
  return url.href;
}
