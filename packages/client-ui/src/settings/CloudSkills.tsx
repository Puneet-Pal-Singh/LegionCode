import { useState } from "react";
import { Box, Check, ChevronRight, Cloud, Copy } from "lucide-react";
import { cloudSkills } from "@legioncode/sdk/cloud-skills";
import { DeferredMarkdown } from "../DeferredMarkdown.js";
import { PRIMARY_BUTTON } from "../actionStyles.js";
import { EnvironmentDialog } from "../workspace/EnvironmentDialog.js";
import { ConnectionGroup } from "./ConnectionSettings.js";

type CloudSkill = (typeof cloudSkills)[number];
const plugins = new Map(cloudSkills.map(skill => [skill.plugin, skill.pluginTitle]));

export function CloudSkills() {
  const [selected, select] = useState<CloudSkill>();
  return <section aria-label="Cloud skills" className="lc-connections">
    {Array.from(plugins, ([plugin, title]) => (
      <ConnectionGroup key={plugin} title={title}>
        {cloudSkills.filter(skill => skill.plugin === plugin).map(skill => {
          const Icon = skill.userInvocable ? Cloud : Box;
          return <button type="button" key={skill.name} aria-haspopup="dialog"
            onClick={() => select(skill)} className="lc-catalog-row text-left focus-visible:-outline-offset-2">
            <Icon size={18} aria-hidden className="text-zinc-400" />
            <span className="lc-connection-label">
              <strong>{skill.displayName}</strong>
              <small>{skill.description}</small>
            </span>
            <ChevronRight size={16} aria-hidden className="text-zinc-400" />
          </button>;
        })}
      </ConnectionGroup>
    ))}
    {selected && <CloudSkillPreview skill={selected} close={() => select(undefined)} />}
  </section>;
}

export function CloudSkillPreview({ skill, close }: { skill: CloudSkill; close: () => void }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle");
  async function copyMention() {
    try {
      await navigator.clipboard.writeText(skill.reference);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
  }
  return <EnvironmentDialog title={skill.displayName} close={close} hideFooter>
    <p className="text-sm text-zinc-400">Skill from {skill.pluginTitle}</p>
    <p className="mt-2 leading-relaxed text-zinc-300">{skill.description}</p>
    <div role="region" aria-label="Skill instructions" tabIndex={0}
      className="lc-markdown my-5 max-h-[44dvh] overflow-auto overscroll-contain rounded-xl border border-white/10 bg-black/20 p-4 focus-visible:outline-zinc-400">
      <DeferredMarkdown disallowedElements={["img"]}>{skill.body}</DeferredMarkdown>
    </div>
    {skill.userInvocable ? <footer className="flex flex-wrap items-center justify-between gap-3">
      <code className="select-all text-sm text-indigo-300 [overflow-wrap:anywhere]">{skill.reference}</code>
      <button type="button" className={PRIMARY_BUTTON} onClick={copyMention} aria-live="polite">
        {copyState === "copied" ? <><Check size={15} />Copied</> : <><Copy size={15} />Copy mention</>}
      </button>
      {copyState === "failed" && <p role="alert" className="text-sm text-amber-300">Select the mention and copy it manually.</p>}
    </footer> : <p className="text-sm text-zinc-400">
      Choose <strong>Create environment</strong>, select your repositories, then choose <strong>Set up and publish</strong>.
      LegionCode attaches this skill automatically.
    </p>}
  </EnvironmentDialog>;
}
