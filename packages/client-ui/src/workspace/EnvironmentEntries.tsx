import { useState } from "react";
import { ChevronDown, Eye, EyeOff, Trash2 } from "lucide-react";
import { CloudAccessSchema, CloudSecretWriteSchema, type CloudAccess } from "@repo/platform-protocol";
import { EnvironmentDialog } from "./EnvironmentDialog.js";

export type SecretWrites = { key: string; value: string }[];
type Entry = CloudAccess["secrets"][number] & { value: string };
const field = "min-w-0 rounded-xl border border-white/10 bg-transparent px-3 py-3 focus:border-blue-500 focus:!outline-none";
const empty = (): Entry => ({ key: "", value: "", scope: "environment", domains: [] });

function parse(text: string) {
  return text.split(/\r?\n/).filter(line => line.trim() && !line.trim().startsWith("#")).map(line => {
    const pair = line.trim().replace(/^export\s+/, "");
    const at = pair.indexOf("=");
    const value = at < 0 ? "" : pair.slice(at + 1).trim();
    return { ...empty(), key: (at < 0 ? pair : pair.slice(0, at)).trim(), value: value.replace(/^(['"])(.*)\1$/, "$2") };
  });
}

export function EnvironmentEntries({ access, secret, writes, close, save }: {
  access: CloudAccess; secret: boolean; writes: SecretWrites; close: () => void;
  save: (access: CloudAccess, values: SecretWrites) => void;
}) {
  const [rows, setRows] = useState<Entry[]>(() => {
    const list = secret ? access.secrets.map(s => ({ ...s, value: writes.find(w => w.key === s.key)?.value ?? "" }))
      : access.variables.map(v => ({ ...v, domains: [] }));
    return list.length ? list : [empty()];
  });
  const [paste, setPaste] = useState("");
  const [error, setError] = useState("");
  const [visible, show] = useState<number>();
  const update = (index: number, patch: Partial<Entry>) => {
    setError("");
    setRows(rows.map((item, i) => i === index ? { ...item, ...patch } : item));
  };
  const filled = rows.filter(r => r.key || r.value || r.domains.length || r.ref);
  function apply() {
    const entries = [...filled, ...parse(paste)];
    if (secret && entries.some(e => !e.domains.some(Boolean) && (e.value || !e.ref)))
      return setError("Add an allowed domain for each new HTTP secret.");
    const values = secret ? entries.filter(e => e.value).map(({ key, value }) => ({ key, value })) : writes;
    if (secret && (values.some(v => !CloudSecretWriteSchema.safeParse(v).success) || entries.some(e => {
      const original = access.secrets.find(s => e.ref && s.ref === e.ref);
      return !e.value && (!original || original.key !== e.key || original.scope !== e.scope ||
        original.domains.join() !== e.domains.join());
    }))) return setError("Enter a printable value for each new or changed secret. Saved values cannot be read back.");
    const next = CloudAccessSchema.safeParse(secret
      ? { ...access, secrets: entries.map(({ key, scope, domains, ref }) => ({ key, scope, domains: domains.filter(Boolean), ref })) }
      : { ...access, variables: entries.map(({ key, scope, value }) => ({ key, scope, value })) });
    if (!next.success) return setError("Check for duplicate or reserved keys, invalid domains or oversized values. Use up to 16 secrets and 32 variables.");
    save(next.data, values);
  }
  return <EnvironmentDialog title={secret ? "Manage secrets" : "Manage environment variables"} width={880} close={close} save={apply}>
    <div className="space-y-3">
      {rows.map((row, i) => <div key={i} className="flex flex-wrap items-center gap-2">
        <input className={field + " flex-[1_1_150px]"} aria-label={"Key " + (i + 1)} placeholder="Key" value={row.key}
          onChange={e => update(i, { key: e.target.value })} />
        <div className="relative flex flex-[2_1_180px]">
          <input className={field + " w-full pr-10 rounded-r-none"} aria-label={"Value " + (i + 1)} autoComplete="off"
            type={secret && visible !== i ? "password" : "text"} placeholder={row.ref ? "Saved · replace value" : "Value"}
            value={row.value} onChange={e => update(i, { value: e.target.value })}/>
          {secret && <button type="button" aria-label={visible === i ? "Hide value" : "Show value"} disabled={!row.value}
            className="absolute inset-y-0 right-3 text-zinc-400 disabled:opacity-40" onClick={() => show(visible === i ? undefined : i)}>
            {visible === i ? <EyeOff size={17}/> : <Eye size={17}/>}</button>}
        </div>
        <select className={field + " -ml-2 rounded-l-none border-l-0 bg-white/[0.035]"} aria-label={"Scope " + (i + 1)} value={row.scope}
          onChange={e => update(i, { scope: e.target.value === "personal" ? "personal" : "environment" })}>
          <option value="environment">Environment</option><option value="personal">Personal</option>
        </select>
        {secret && <details className="max-w-full flex-[1_1_140px]">
          <summary className={field + " flex cursor-pointer items-center justify-between gap-1 truncate"}>{row.domains.length ? row.domains.length + " selected" : "No domains"}<ChevronDown size={14}/></summary>
          <input className={field + " mt-1 w-full"} aria-label={"Exact domains " + (i + 1)}
            placeholder="api.example.com" value={row.domains.join(",")} onChange={e => update(i, { domains: e.target.value ? e.target.value.split(/[,\s]+/) : [] })}/>
        </details>}
        <button type="button" aria-label={"Remove row " + (i + 1)} className="p-2 text-zinc-400 hover:text-white"
          onClick={() => { show(undefined); setRows(rows.filter((_, j) => i !== j)); }}><Trash2 size={17}/></button>
      </div>)}
      <input data-initial-focus type={secret && paste.includes("=") ? "password" : "text"} className={field + " w-full"} placeholder="Paste your .env or type a key" aria-label="Paste your .env or type a key"
        autoComplete="off" value={paste} onChange={e => setPaste(e.target.value)}
        onPaste={e => {
          const text = e.clipboardData.getData("text");
          if (!text.includes("=") && !text.includes("\n")) return;
          e.preventDefault(); setRows([...filled, ...parse(text)]); setPaste("");
        }}
        onKeyDown={e => {
          if (e.key === "Enter" && paste.trim()) {
            e.preventDefault(); setRows([...filled, ...parse(paste)]); setPaste("");
          }
        }}/>
      <p className="text-xs text-zinc-400">{secret
        ? "Separate allowed hosts with commas. Saved values stay hidden."
        : "Variables are visible to the agent and installer. Use HTTP secrets for credentials."}</p>
      {error && <p role="alert" className="text-rose-300">{error}</p>}
    </div>
  </EnvironmentDialog>;
}
