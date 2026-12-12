import { useState } from "react";
import { recommendations } from "./mcpDirectory";

const workflows = [
  {
    name: "issue-triage", server: "Linear", command: "triage", description: "Triage a Linear issue",
    body: "Read the issue and its linked reports. Separate confirmed symptoms from hypotheses. Find the owning code, list reproduction steps and suggest acceptance criteria. Leave the issue unchanged.",
  },
  {
    name: "pull-request-review", server: "GitHub", command: "review-pr", description: "Review a pull request",
    body: "Read the pull request, diff and checks. Trace changed behavior through callers. Prioritize actionable regressions with file and line references. Summarize missing evidence and draft feedback without posting it.",
  },
  {
    name: "error-diagnosis", server: "Sentry", command: "diagnose", description: "Investigate an error report",
    body: "Compare the first and most recent events. Trace application stack frames to the current code and identify relevant changes. Omit personal data from examples. Report the likely cause, uncertainty and a verification step.",
  },
  {
    name: "library-lookup", server: "Context7", command: "lookup", description: "Check library usage against the installed version",
    body: "Identify the installed library version and the API used by the project. Look up its versioned documentation. Cite the relevant page and explain any mismatch with the smallest useful code example.",
  },
];

export function WorkspacePluginDirectory({ installed, choose }: {
  installed: string[];
  choose: (json: string) => void;
}) {
  const [query, search] = useState("");
  const searchTerm = query.trim().toLowerCase().replace(/^(?:\/skill:|[$/])/, "");
  const visible = workflows.filter(item =>
    [item.name, item.server, item.command, item.description].join(" ").toLowerCase().includes(searchTerm));
  return (
    <details>
      <summary className="cursor-pointer text-sm font-medium">Discover plugins</summary>
      <input type="search" className="ui-input my-3 w-full px-3 py-2" value={query} aria-label="Search plugins"
        placeholder="Search plugins and commands" onChange={e => search(e.target.value)} />
      {!visible.length && <p>No plugins match your search.</p>}
      <div className="divide-y divide-white/10">
        {visible.map(({ name, server, description, command, body }) => {
          const saved = installed.includes(name);
          const preset = recommendations.find(item => item.title === server)?.entry;
          return (
            <div key={name} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{description}</div>
                <div className="mt-1 text-xs text-zinc-400">{server} · <code>${name}</code> · <code>/{command}</code></div>
              </div>
              <button type="button" className="rounded-md border border-white/15 px-3 py-1.5 hover:bg-white/5 disabled:opacity-50"
                disabled={saved} onClick={() => choose(JSON.stringify({
                  name,
                  skills: [{ name, description, body }],
                  commands: [{ name: command, description, body: body + "\nRequest: $ARGUMENTS" }],
                  mcpServers: preset ? { [preset.name]: preset.config } : undefined,
                }, null, 2))}>{saved ? "Installed" : "Review"}</button>
            </div>
          );
        })}
      </div>
    </details>
  );
}
