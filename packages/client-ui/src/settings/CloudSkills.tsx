import { PersonalSkills } from "./PersonalSkills.js";
import { useState } from "react";
import { Box, Check, ChevronRight, Cloud, Copy } from "lucide-react";
import { cloudSkills } from "@legioncode/sdk/cloud-skills";
import { DeferredMarkdown } from "../DeferredMarkdown.js";
import { PRIMARY_BUTTON } from "../actionStyles.js";
import { EnvironmentDialog } from "../workspace/EnvironmentDialog.js";
import { ConnectionGroup, ConnectionSearch } from "./ConnectionSettings.js";

type CloudSkill = (typeof cloudSkills)[number];
const catalog = cloudSkills.map(skill => ({
  skill, search: [skill.reference, skill.displayName, skill.pluginTitle, skill.description].join(" ").toLowerCase(),
}));

export function CloudSkills() {
  const [selected, select] = useState<CloudSkill>();
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const groups = new Map<string, CloudSkill[]>();
  for (const { skill, search } of catalog) {
    if (term && !search.includes(term)) continue;
    const group = groups.get(skill.plugin);
    if (group) group.push(skill);
    else groups.set(skill.plugin, [skill]);
  }
  return <section aria-label="Cloud skills" className="lc-connections">
    <ConnectionSearch label="Search Cloud skills or plugins" value={query} onChange={setQuery} />
    <PersonalSkills term={term} />
    {!groups.size && <p role="status">No matching Cloud skills.</p>}
    {Array.from(groups, ([plugin, skills]) => (
      <ConnectionGroup key={plugin} title={skills[0]!.pluginTitle}>
        {skills.map(skill => {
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
      {skill.usage ?? "This skill is available through its associated workflow."}
    </p>}
  </EnvironmentDialog>;
}
