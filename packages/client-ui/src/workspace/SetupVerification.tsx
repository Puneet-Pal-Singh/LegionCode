import { useContext, type ReactNode } from "react";
import { Box, Cloud } from "lucide-react";
import { EnvironmentTabContext } from "./EnvironmentTabContext.js";
import { automaticPrompt, setupChecks, setupInstallers } from "./automaticSetup.js";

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
      Use <span className="text-indigo-300"><Box size={15} className="inline align-text-bottom" /> Cloud Environment Onboarding: Setup</span> to set up this cloud environment
    </summary>
    <div className="mt-3 border-t border-white/10 pt-3">{children}</div>
  </details>;
}

export function SetupIcon() {
  return <div aria-hidden className="mx-auto mb-6 grid h-16 w-20 -rotate-6 place-items-center rounded-xl border border-sky-300/60 bg-sky-600 text-white shadow-lg"
      style={{ backgroundImage: "linear-gradient(#ffffff20 1px,transparent 1px),linear-gradient(90deg,#ffffff20 1px,transparent 1px)", backgroundSize: "10px 10px" }}>
      <Cloud size={44} strokeWidth={1.35}/>
    </div>;
}

export function SetupIntroduction() {
  return <header className="mx-auto max-w-xl px-4 pb-4 pt-12 text-center">
    <SetupIcon />
    <h2 className="text-lg font-medium">Cloud environment setup</h2>
    <p className="mt-2 text-zinc-300">LegionCode will prepare your project for cloud chats and ask you to review any changes that need your attention.</p>
  </header>;
}

// Only the original setup reply is formatted. Keep the transcript intact for replay.
export function useSetupReply() {
  const { setup, entry } = useSetupEntry();
  if (!setup || !entry) return;
  const { draft } = entry;
  const format = (content: string) => {
    if (!setupInstallers(content, draft.repositories.length)) return content;
    const inspection = content.slice(0, content.toLowerCase().lastIndexOf("setup:")).replace(/[*`\s]+$/, "");
    const checks = setupChecks(draft);
    const published = entry.snapshot && JSON.stringify(entry.published) === JSON.stringify(draft);
    const snapshot = published ? entry.snapshot : entry.prepared;
    const revisions = setup.revisions;
    const verified = revisions && snapshot && snapshot.repositories.length === revisions.length &&
      snapshot.repositories.every((repo, i) => repo.commit === revisions[i] && repo.id === draft.repositories[i]?.id);
    const building = setup.phase === "build";
    if (!checks || revisions?.length !== draft.repositories.length || (!building && !verified)) {
      return inspection || "Repository inspection complete.";
    }
    const status = building ? "Verifying setup…" : published ? "Development setup verified and published privately." : "Setup verified. Publication pending.";
    const lines = ["## " + draft.repositories[0]!.name + " cloud environment", "", "**" + status + "**", "",
      "### Repository verification", "", "| Repository | Commit |", "| --- | --- |"];
    draft.repositories.forEach((repo, i) => lines.push("| `" + repo.owner + "/" + repo.name + "` | `" + revisions[i] + "` |"));
    const installs = checks.flatMap((commands, i) => {
      const repo = draft.repositories[i]!;
      const install = commands.filter(command => /^(pnpm install |npm ci |python3 |go mod download|cargo fetch )/.test(command));
      if (!install.length) return [];
      if (install[0]?.startsWith("pnpm ")) install.unshift('cache=$(mktemp -d)');
      return checks.length > 1 ? ["# " + repo.owner + "/" + repo.name, ...install] : install;
    });
    if (installs.length) lines.push("", "### Installation commands", "", "```bash", ...installs, "```");
    lines.push("", "### Verification results");
    const result = building ? "Pending" : "✅ Passed";
    checks.forEach((commands, i) => {
      if (checks.length > 1) lines.push("", "#### " + draft.repositories[i]!.name);
      lines.push("", "| Command or check | Result |", "| --- | --- |");
      for (const command of commands) lines.push("| `" + command + "` | " + result + " |");
    });
    lines.push("| Fresh sandbox restore | " + result + " |");
    if (!building) {
      lines.push("", "### Environment settings", "", "- ✅ Install script saved and verified.");
      if (draft.startInstructions && draft.startInstructions === snapshot?.startInstructions) lines.push("- ✅ Start skill saved.");
    }
    return lines.join("\n");
  };
  return { prompt: automaticPrompt(draft), format };
}
