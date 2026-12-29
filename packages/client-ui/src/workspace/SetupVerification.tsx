import { onboardingSkill, reviewPrompt, setupPrompt } from "@legioncode/sdk/cloud-skills";
import { CloudSkillPreview } from "../settings/CloudSkills.js";
import { useContext, useState, type ReactNode } from "react";
import { Box, Check, Cloud, CodeXml, Copy } from "lucide-react";
import { SyntaxHighlighter, vscDarkPlus } from "../syntaxHighlighting.js";
import { EnvironmentTabContext } from "./EnvironmentTabContext.js";
import { isPublished } from "./CloudSetupActions.js";
import { matchesAutomaticSetup, setupChecks, setupInstallers } from "./automaticSetup.js";

function useSetupEntry() {
  const controller = useContext(EnvironmentTabContext);
  const setup = controller?.setup;
  const entry = setup?.config.catalog?.environments.find(item => item.id === setup.id);
  return { setup, entry, failed: controller?.panel?.id === setup?.id && controller?.panel?.failed };
}

export function SetupPrompt({ content, children }: { content: string; children: ReactNode }) {
  const { entry } = useSetupEntry();
  const [preview, setPreview] = useState(false);
  const request = content === reviewPrompt ? reviewPrompt :
    content === setupPrompt || (entry && matchesAutomaticSetup(content, entry.draft)) ? setupPrompt : undefined;
  if (!request) return children;
  const [before, after] = request.split(onboardingSkill.reference);
  return <>{before}<button type="button" aria-haspopup="dialog" className="inline text-left text-indigo-300 hover:underline"
    onClick={() => setPreview(true)}><Box size={15} className="inline align-text-bottom" /> {onboardingSkill.pluginTitle}: {onboardingSkill.displayName}</button>{after}
    {preview && <CloudSkillPreview skill={onboardingSkill} close={() => setPreview(false)} />}
  </>;
}

export function SetupCommands({ source, children }: { source: string; children: ReactNode }) {
  const { entry } = useSetupEntry();
  const [result, setResult] = useState("");
  const commands = entry && setupChecks(entry.draft)?.commands;
  if (!commands || source.trimEnd() !== commands) return <pre>{children}</pre>;
  async function copy() {
    try {
      await navigator.clipboard.writeText(source.trimEnd());
      setResult("Copied");
    } catch {
      setResult("Copy failed");
    }
  }
  return <div className="overflow-hidden rounded-2xl border border-white/10 bg-white/[0.09]">
    <div className="flex items-center gap-2 px-4 pt-2 text-sm">
      <CodeXml size={16} aria-hidden/>Bash
      <span className="ml-auto text-xs text-zinc-400" role="status">{result}</span>
      <button type="button" aria-label="Copy installation commands" onClick={copy} className="rounded p-2 hover:bg-white/10">
        {result === "Copied" ? <Check size={16}/> : <Copy size={16}/>}
      </button>
    </div>
    <SyntaxHighlighter language="bash" style={vscDarkPlus} wrapLongLines
      codeTagProps={{ className: "language-bash", style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }}
      customStyle={{ whiteSpace: "pre-wrap", background: "transparent", margin: 0, fontSize: "0.86em", padding: "0.75rem 1rem 1rem" }}>
      {commands}
    </SyntaxHighlighter>
  </div>;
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
  const { setup, entry, failed } = useSetupEntry();
  if (!setup || !entry) return;
  const { draft } = entry;
  const format = (content: string) => {
    if (!setupInstallers(content, draft.repositories.length)) return content;
    const inspection = content.slice(0, content.toLowerCase().lastIndexOf("setup:")).replace(/[*`\s]+$/, "");
    const published = !failed && isPublished(entry);
    const snapshot = published ? entry.snapshot : entry.prepared;
    const revisions = setup.revisions;
    const verified = revisions && snapshot && snapshot.repositories.length === revisions.length &&
      snapshot.repositories.every((repo, i) => repo.commit === revisions[i] && repo.id === draft.repositories[i]?.id);
    // A previous installer format may have been retired. Keep its verified
    // snapshot visible without interpreting old or user-edited shell text.
    const report = setupChecks(draft) ?? (published && verified && draft.installScript
      ? { commands: undefined, checks: [["Saved install script"]] } : undefined);
    const building = setup.phase === "build";
    if (failed || !report || revisions?.length !== draft.repositories.length || (!building && !verified)) {
      return inspection || "Repository inspection complete.";
    }
    const status = building ? "Verifying setup…" : published ? "Development setup verified and published privately." : setup.phase === "publish" ? "Setup verified. Publication pending." : "Setup verified. Draft saved.";
    const lines = ["## " + draft.repositories[0]!.name + " cloud environment", "", "**" + status + "**", "",
      "### Repository verification", "", "| Repository | Commit |", "| --- | --- |"];
    draft.repositories.forEach((repo, i) => lines.push("| `" + repo.owner + "/" + repo.name + "` | `" + revisions[i] + "` |"));
    const { commands, checks } = report;
    if (commands) lines.push("", "### Installation commands", "", "```bash", commands, "```");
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
  return { matches: (text: unknown) => typeof text === "string" && matchesAutomaticSetup(text, draft), format };
}
