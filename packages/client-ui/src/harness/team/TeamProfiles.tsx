import { useState } from "react";
import type { TeamModel } from "./assignments.js";
import {
  nameLimit, nickname, profileLimit, removeProfile, saveProfile, useTeamProfiles, type TeamProfile,
} from "./teamProfileStore.js";

export { useTeamProfiles };

function binding({ harness, modelId }: TeamProfile | TeamModel) {
  return JSON.stringify([harness, modelId]);
}

function connectedModels(options: readonly TeamModel[]) {
  const groups = new Map<string, TeamModel[]>();
  for (const option of options) {
    const key = binding(option);
    const group = groups.get(key);
    if (group) group.push(option);
    else groups.set(key, [option]);
  }
  return groups;
}

function describe(models: readonly TeamModel[]) {
  const first = models[0];
  if (!first) return "Unavailable";
  return [first.harness, first.model, first.modelId, models.map(model => model.account).join(", ")].join(" · ");
}

const control = "min-w-0 rounded-md border border-white/15 bg-zinc-900 px-2 py-1.5 text-zinc-100";
const action = "rounded-md px-2 py-1.5 hover:bg-white/10 disabled:opacity-40";

export function TeamProfiles({ options }: { options: readonly TeamModel[] }) {
  const profiles = useTeamProfiles();
  const [editing, setEditing] = useState<TeamProfile>();
  const [name, setName] = useState("");
  const [choice, setChoice] = useState("");
  const [error, setError] = useState("");
  const groups = connectedModels(options);
  const selected = groups.get(choice);
  const full = !editing && profiles.length >= profileLimit;

  function edit(item?: TeamProfile) {
    setEditing(item);
    setName(item?.name ?? "");
    setChoice(item ? binding(item) : "");
    setError("");
  }

  function save() {
    const label = name.trim().replace(/^@/, "");
    if (!nickname.safeParse(label).success) {
      setError(`Choose a non-reserved name of 2–${nameLimit} letters, digits, hyphens or underscores, starting with a letter.`);
      return;
    }
    if (!selected?.[0]) return;
    const message = saveProfile(label, selected[0], editing);
    if (message) setError(message);
    else edit();
  }

  return <details className="min-w-0">
    <summary className="cursor-pointer py-1 font-medium">Reviewer nicknames ({profiles.length}/{profileLimit})</summary>
    <div className="grid min-w-0 grid-cols-1 gap-2 py-1">
      <p className="text-zinc-400">Type @ to find models and files, or @: for models only. Nicknames stay on this device. Choose an account when several match.</p>
      {profiles.map(item => <div key={item.name} className="flex items-center gap-1">
        <span className="min-w-0 flex-1 break-words"><strong>@{item.name}</strong>{" · "}
          {describe(groups.get(binding(item)) ?? [])}</span>
        <button type="button" className={action} aria-label={"Edit @" + item.name}
          onClick={() => edit(item)}>Edit</button>
        <button type="button" className={action} aria-label={"Remove @" + item.name}
          onClick={() => { removeProfile(item); edit(); }}>Remove</button>
      </div>)}
      {full ? <p>Remove a nickname to add another.</p> : <>
        <div className="flex flex-wrap gap-1">
          <input aria-label="Reviewer nickname" placeholder="@Astra" autoComplete="off" spellCheck={false}
            className={control + " w-28"} value={name}
            onChange={event => { setName(event.target.value); setError(""); }}
            onKeyDown={event => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              event.stopPropagation();
              if (!event.nativeEvent.isComposing && selected) save();
            }} />
          <select aria-label="Reviewer model" className={control + " flex-1 basis-40"} value={selected ? choice : ""}
            onChange={event => { setChoice(event.target.value); setError(""); }}>
            <option value="" disabled>Choose connected model</option>
            {Array.from(groups, ([key, models]) => <option key={key} value={key}>{describe(models)}</option>)}
          </select>
          <button type="button" className={action} disabled={!selected || !name.trim()} onClick={save}>
            {editing ? "Update" : "Add"}
          </button>
          {editing && <button type="button" className={action} onClick={() => edit()}>Cancel</button>}
        </div>
        {selected && <p className="break-words" role="status">{describe(selected)}</p>}
        {error && <p role="alert" className="text-amber-300">{error}</p>}
      </>}
    </div>
  </details>;
}
