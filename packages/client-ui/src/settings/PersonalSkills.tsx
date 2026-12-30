import { useEffect, useState } from "react";
import { listPersonalSkills, parseSkillDocument, personalReference, skillDocument, type PersonalSkillEntry } from "@legioncode/sdk/cloud-skills";
import { useAppAccount } from "../account/AccountProvider.js";
import { EnvironmentDialog } from "../workspace/EnvironmentDialog.js";
import { PRIMARY_BUTTON } from "../actionStyles.js";

export function PersonalSkills({ term }: { term: string }) {
  const account = useAppAccount();
  if (!account || account.offline) return <p>Connect your account to manage personal skills.</p>;
  return <Library key={account.user.id} term={term} connect={account.cloudClient} />;
}

function Library({ term, connect }: { term: string; connect: NonNullable<ReturnType<typeof useAppAccount>>["cloudClient"] }) {
  const [client] = useState(() => connect());
  const [version, refresh] = useState(0);
  const [entries, setEntries] = useState<PersonalSkillEntry[]>();
  const [draft, edit] = useState<{ entry?: PersonalSkillEntry; text: string }>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const reload = () => refresh(v => v + 1);
    window.addEventListener("focus", reload);
    void listPersonalSkills(client, controller.signal).then(
      items => { if (!controller.signal.aborted) setEntries(items); },
      () => { if (!controller.signal.aborted) fail("Could not load personal skills. Refresh to retry."); },
    );
    return () => { controller.abort(); window.removeEventListener("focus", reload); };
  }, [client, version]);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    fail("");
    try { await action(); }
    catch { fail("Check the SKILL.md name, description and body. If the skill changed, refresh and reopen it."); }
    finally { setBusy(false); }
  }
  function save(remove: boolean) {
    if (!draft) return;
    const { text, entry } = draft;
    void run(async () => {
      if (remove && entry) {
        if (!window.confirm("Delete " + personalReference(entry.name) + " across your account?")) return;
        await client.personalSkills({ action: "delete", name: entry.name, revision: entry.revision });
      } else {
        const { name } = parseSkillDocument(skillDocument.parse(text));
        if (entry && name !== entry.name) throw new Error();
        await client.personalSkills({ action: "save", name, text, revision: entry?.revision ?? null });
      }
      edit(undefined);
      refresh(v => v + 1);
    });
  }
  const alert = error && <p role="alert" className="text-sm text-amber-300">{error}</p>;
  return <section aria-label="Personal skills" className="mb-4 space-y-2">
    <div className="flex items-center gap-3">
      <strong className="mr-auto">Personal skills</strong>
      <button disabled={busy} onClick={() => { fail(""); refresh(v => v + 1); }}>Refresh</button>
      <button className={PRIMARY_BUTTON} disabled={busy} onClick={() => { fail(""); edit({ text: "---\nname: \ndescription: \n---\n" }); }}>New skill</button>
    </div>
    <p className="text-sm text-zinc-400">Saved privately to your account. Type $ to use a skill in chat.</p>
    {!draft && alert}
    {entries?.filter(item => (personalReference(item.name) + " " + item.description).toLowerCase().includes(term)).map(item =>
      <button key={item.name} disabled={busy} className="lc-catalog-row text-left" onClick={() => void run(async () => {
        const result = await client.personalSkills({ action: "read", name: item.name });
        if (!result.text || !result.entries[0]) throw new Error();
        edit({ entry: result.entries[0], text: result.text });
      })}><span className="lc-connection-label"><strong>{personalReference(item.name)}</strong><small>{item.description}</small></span></button>)}
    {draft && <EnvironmentDialog title={draft.entry ? personalReference(draft.entry.name) : "New personal skill"}
      hideFooter close={() => { if (!busy) { edit(undefined); fail(""); } }}>
      <p className="text-sm text-zinc-400">Use a lowercase dashed name, a description and instructions. Keep secrets out of SKILL.md.</p>
      <input aria-label="Import SKILL.md" className="my-3" type="file" accept=".md" disabled={busy} onChange={event => {
        const file = event.target.files?.[0];
        if (file) void run(async () => {
          if (file.name !== "SKILL.md" || file.size > 24576) throw new Error();
          edit({ ...draft, text: await file.text() });
        });
      }} />
      <textarea aria-label="SKILL.md" className="w-full rounded-lg bg-black/30 p-3 font-mono text-sm" rows={12}
        value={draft.text} disabled={busy} onChange={event => edit({ ...draft, text: event.target.value })} />
      {alert}
      <footer className="mt-3 flex justify-end gap-4">
        {draft.entry && <button disabled={busy} onClick={() => save(true)}>Delete</button>}
        <button disabled={busy} className={PRIMARY_BUTTON} onClick={() => save(false)}>Save skill</button>
      </footer>
    </EnvironmentDialog>}
  </section>;
}
