import { useContext, type ReactNode } from "react";
import { Box } from "lucide-react";
import { EnvironmentTabContext } from "./EnvironmentTabContext.js";
import { automaticPrompt, setupChecks } from "./automaticSetup.js";

function useSetupEntry() {
  const setup = useContext(EnvironmentTabContext)?.setup;
  const entry = setup?.config.catalog?.environments.find(item => item.id === setup.id);
  return { setup, entry };
}

export function SetupPrompt({ content, children }: { content: string; children: ReactNode }) {
  const { entry } = useSetupEntry();
  if (!entry || content !== automaticPrompt(entry.draft)) return children;
  return <details>
    <summary className="cursor-pointer list-none rounded focus-visible:outline">
      Use <span className="text-indigo-300"><Box size={15} className="inline align-text-bottom" /> Cloud environment setup</span> to
      set up and publish {entry.draft.name} privately.
    </summary>
    <div className="mt-3 border-t border-white/10 pt-3">{children}</div>
  </details>;
}

export function SetupVerification() {
  const { setup, entry } = useSetupEntry();
  if (!entry || !setup?.revisions || setup.phase === "inspect" || setup.phase === "save") return null;
  const checks = setupChecks(entry.draft);
  if (!checks) return null;
  const published = entry.snapshot && JSON.stringify(entry.published) === JSON.stringify(entry.draft);
  const snapshot = published ? entry.snapshot : entry.prepared;
  const verified = snapshot && snapshot.repositories.length === setup.revisions.length &&
    snapshot.repositories.every((repo, i) => repo.commit === setup.revisions?.[i] && repo.id === entry.draft.repositories[i]?.id);
  const building = setup.phase === "build";
  if (!building && !verified) return null;
  return <section className="lc-markdown min-w-0 space-y-4" aria-label="Environment verification">
    <p aria-live="polite"><strong>{building ? "Running setup checks…" : published ?
      "Private environment published." : "Setup verified. Publication pending."}</strong></p>
    {entry.draft.repositories.map((repo, index) => <div key={repo.id} className="space-y-2">
      <h3 className="break-all">{repo.owner}/{repo.name} <code>{setup.revisions?.[index]?.slice(0, 8)}</code></h3>
      <table className="w-full table-fixed text-left text-sm">
        <thead><tr><th>Command or check</th><th className="w-24">Result</th></tr></thead>
        <tbody>{[...checks[index]!, ...(index === checks.length - 1 ? ["Fresh sandbox restore"] : [])].map(line =>
          <tr key={line} className="border-t border-white/10">
            <td className="py-2 pr-3"><code className="whitespace-pre-wrap [overflow-wrap:anywhere]">{line}</code></td>
            <td className="text-zinc-300">{building ? "Pending" : "Passed"}</td>
          </tr>)}</tbody>
      </table>
    </div>)}
    {!building && <p className="text-sm text-zinc-400">Setup verified the checks above. Full CI and signed-in workflows run separately.</p>}
  </section>;
}
