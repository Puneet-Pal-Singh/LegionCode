import { SECONDARY_BUTTON } from "../actionStyles.js";
import { useState } from "react";
import { BookOpen, ChevronRight, Info, KeyRound, Lock, Pencil, X } from "lucide-react";
import { CloudHostSchema, CloudPortSchema, packageHosts, type CloudAccess } from "@repo/platform-protocol";
import { EnvironmentDialog } from "./EnvironmentDialog.js";
import { EnvironmentEntries, type SecretWrites } from "./EnvironmentEntries.js";

const card = "ui-surface-section divide-y divide-white/10 px-4";
const row = "flex min-h-[44px] w-full items-center justify-between gap-3 py-2.5 text-left";
const note = "block text-xs leading-5 text-zinc-400";
type Panel = "network" | "credentials" | "ports" | "domains" | "packages" | "variables" | "secrets";
export const defaultEnvironmentAccess: CloudAccess = { unrestricted: false, packages: true, domains: [], ports: [], ssh: false, secrets: [], variables: [] };

function ListEditor({ ports, items, close, save }: {
  ports: boolean; items: string[]; close: () => void; save: (items: string[]) => void;
}) {
  const [list, set] = useState(items);
  const [input, edit] = useState("");
  const [error, warn] = useState("");
  function add(text: string, apply = false) {
    const values = text.split(/[,\s]+/).filter(Boolean).map(s => s.toLowerCase());
    const next = Array.from(new Set([...list, ...values]));
    if (ports ? next.length > 16 || next.some(v => !/^[1-9]\d*$/.test(v) || !CloudPortSchema.safeParse(Number(v)).success)
      : next.length > 64 || next.some(v => !CloudHostSchema.safeParse(v).success)) {
      warn(ports ? "Enter up to 16 ports between 1024 and 65535." : "Use up to 64 exact hostnames without URLs or wildcards.");
      return;
    }
    set(next); edit(""); warn("");
    if (apply) save(next);
  }
  return <EnvironmentDialog title={ports ? "Edit HTTP Preview ports" : "Additional allowed domains"} close={close} action="Apply" save={() => add(input, true)}>
    <p>{ports ? "Add a port to allow a private preview. Remove it to block new requests after applying the change." : "Allow a specific host for HTTP and HTTPS requests."}</p>
    <div className="my-2 flex flex-wrap items-center gap-2 ui-input p-2 focus-within:border-zinc-500 focus-within:ring-1 focus-within:ring-zinc-400">
      {list.map(v => <button key={v} type="button" aria-label={"Remove " + v} className="flex max-w-full items-center gap-1 rounded-lg bg-white/10 px-2 py-1"
        onClick={() => set(list.filter(s => s !== v))}><span className="truncate">{v}</span><X size={14}/></button>)}
      <input className="min-w-28 flex-1 bg-transparent p-1 focus:!outline-none" placeholder={ports ? "Add a port" : "Add a domain"} value={input}
        onChange={e => { edit(e.target.value); warn(""); }}
        onPaste={e => { e.preventDefault(); const text = e.clipboardData.getData("text"); edit(text); add(text); }}
        onKeyDown={e => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); add(input); } }}/>
    </div>
    <p className={note}>Press Enter between entries, or paste a comma- or line-separated list.</p>
    {error && <p role="alert" className="text-rose-300">{error}</p>}
  </EnvironmentDialog>;
}

export function EnvironmentAccess({ compact, access = defaultEnvironmentAccess, writes, change }: {
  compact?: boolean; access?: CloudAccess; writes: SecretWrites; change: (access: CloudAccess, writes: SecretWrites) => void;
}) {
  const [panel, open] = useState<Panel>();
  const close = () => open(undefined);
  const update = (patch: Partial<CloudAccess>) => { change({ ...access, ...patch }, writes); close(); };
  const toggle = (key: "unrestricted" | "packages" | "ssh", title: string) =>
    <button role="switch" type="button" aria-checked={access[key]} aria-label={title} disabled={key === "packages" && access.unrestricted}
      className={"shrink-0 rounded-full p-0.5 transition-colors disabled:opacity-40 " + (access[key] ? "bg-[#008cff]" : "bg-white/15")}
      onClick={() => update({ [key]: !access[key] })}>
      <span className={"block size-[16px] rounded-full bg-white transition-transform " + (access[key] ? "ml-[12px]" : "mr-[12px]")} />
    </button>;
  return <>
    <section>
      <h3 className="mb-2 flex items-center justify-between font-medium">Network access
        <button type="button" aria-label="About network access" onClick={() => open("network")}>
          {compact ? <Info size={15}/> : <span className="flex items-center gap-1 text-zinc-400"><BookOpen size={14}/>Docs</span>}</button>
      </h3>
      <div className={card}>
        <div className={row}>Allow unrestricted internet access{toggle("unrestricted", "Allow unrestricted internet access")}</div>
        <div className={row}><span className="flex flex-1 flex-wrap items-center gap-x-2">Allow package manager domains
          <button type="button" aria-label="View included package manager domains" className="text-zinc-400 hover:underline" style={{ marginLeft: compact ? "auto" : 0 }} onClick={() => open("packages")}>
            {compact ? "View included domains (" + packageHosts.length + ")" : <Info size={14}/>}
          </button></span>
          {toggle("packages", "Allow package manager domains")}</div>
        {!compact && <div className={row}>Git checkout access<span className="text-right text-zinc-400">Selected repositories</span></div>}
        <button type="button" className={row} onClick={() => open("domains")}>Additional allowed domains
          <span className="ml-auto truncate text-zinc-400">{access.domains.join(", ") || "No additional domains"}</span><Pencil size={15} className="shrink-0 text-zinc-400"/></button>
      </div>
    </section>
    <div className={card}>
      <div className={row}><span>SSH access<small className={note}>Connect through an SSH gateway. Existing sessions may stay connected.</small></span>
        {toggle("ssh", "SSH access")}</div>
      <button type="button" className={row} onClick={() => open("ports")}><span>HTTP Previews
        <small className={note}>{access.ports.join(", ") || "No HTTP ports"}</small></span><Pencil size={15} className="text-zinc-400"/></button>
    </div>
    {(["secrets", "variables"] as const).map(key => {
      const title = key === "secrets" ? "HTTP secrets" : "Environment variables";
      return <section key={key}>
        <h3 className="mb-2 flex items-center justify-between gap-2 font-medium">{title}
          {key === "secrets" && <button type="button" aria-label="About HTTP secrets" onClick={() => open("credentials")}><Info size={14}/></button>}
          <button type="button" aria-label={"Manage " + title} className={SECONDARY_BUTTON + " ml-auto"} onClick={() => open(key)}>Manage</button>
        </h3>
        <div className={card}><div className={row + " !justify-start"}><KeyRound size={16} className="shrink-0"/>
          <span className="truncate">{access[key].map(item => item.key).join(", ") || (key === "secrets" ? "No HTTP secrets added" : "No environment variables added")}</span>
        </div></div>
      </section>;
    })}
    {!compact && <>
      <section>
        <h3 className="mb-2 font-medium">Privacy</h3>
        <div className={card}><div className={row}>Who can use
          <span className="flex items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1"><Lock size={13}/>Only me</span>
        </div></div>
      </section>
      <details className="group">
        <summary className="mb-2 flex cursor-pointer list-none items-center gap-2">Advanced
          <ChevronRight size={15} className="group-open:rotate-90"/>
        </summary>
        <div className={card}>
          <div className={row}>OIDC<span className="text-zinc-400">No OIDC connections available</span></div>
          <div className={row}>VPN<span className="text-zinc-400">Tailscale unavailable on this runtime</span></div>
        </div>
      </details>
    </>}
    {panel === "network" && <EnvironmentDialog title="Network access" close={close}>
      These rules control agent requests. Install scripts run separately with internet access. Allow only the hosts your project needs.
    </EnvironmentDialog>}
    {panel === "credentials" && <EnvironmentDialog title="HTTP secrets" close={close}>
      Use {"{{KEY}}"} in an HTTPS Authorization header. The proxy supplies the value only to listed hosts. Both scopes are private to this account.
    </EnvironmentDialog>}
    {panel === "packages" && <EnvironmentDialog title="Included package manager domains" close={close}>
      <ul className="grid gap-2 font-mono text-xs sm:grid-cols-2">{packageHosts.map(host => <li key={host}>{host}</li>)}</ul>
    </EnvironmentDialog>}
    {(panel === "ports" || panel === "domains") && <ListEditor ports={panel === "ports"} items={access[panel].map(String)} close={close}
      save={items => update(panel === "ports" ? { ports: items.map(Number) } : { domains: items })}/>}
    {(panel === "variables" || panel === "secrets") && <EnvironmentEntries access={access} secret={panel === "secrets"} writes={writes}
      save={(next, values) => { change(next, values); close(); }} close={close}/>}
  </>;
}
