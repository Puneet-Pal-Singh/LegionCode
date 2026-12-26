import type { LocalTurnConfigurationOptions } from "@repo/platform-protocol";

export function LocalExecutionDetails({
  commandExecution,
}: {
  commandExecution?: LocalTurnConfigurationOptions["commandExecution"];
}): React.JSX.Element | null {
  const entries = (["plan", "build"] as const).flatMap((mode) => {
    const profile = commandExecution?.[mode];
    return profile ? [{ mode, profile }] : [];
  });
  if (entries.length === 0) return null;

  return (
    <dl className="space-y-2 py-1 pl-9 text-sm">
      {entries.map(({ mode, profile }) => (
        <div key={mode}>
          <dt className="font-medium text-zinc-300">
            {mode === "plan" ? "Plan" : "Build"}
          </dt>
          <dd className="mt-0.5 text-zinc-400">
            {profile === "unavailable"
              ? "Commands unavailable"
              : profile === "native_host_sandbox"
                ? "Shell commands and subprocesses"
                : "Single executable"}
            {profile === "single_executable_nofork" ? (
              <p className="mt-1 leading-relaxed">
                Runs with your user account’s filesystem, network and local-service access.
                Child processes and interactive terminals are unavailable.
                {" "}For builds that launch child processes, use File → Set Up Local Execution
                in the installed macOS app and complete verification.
              </p>
            ) : profile === "native_host_sandbox" ? (
              <p className="mt-1 leading-relaxed">
                Bash can run project scripts with the approved Node and npm tools.
                The sandbox has an isolated home, read-only Git metadata and no network access.
              </p>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
