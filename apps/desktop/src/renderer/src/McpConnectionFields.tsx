import { Eye, EyeOff, Plus, X } from "lucide-react";
import { useRef, useState } from "react";

const input = "ui-input min-w-0 px-2 py-1.5 font-mono text-xs";

export function McpConnectionFields({ http, values }: {
  http: boolean;
  values?: Record<string, string>;
}) {
  const [rows, setRows] = useState(() => Object.entries(values ?? {}).map(([key, value], id) => ({
    key, value, id, visible: /^(?:Bearer )?\$?\{(?:env:)?\w+\}$/.test(value),
  })));
  const next = useRef(rows.length);
  const noun = http ? "header" : "variable";
  return (
    <fieldset className="min-w-0 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span>{http ? "HTTP headers" : "Environment variables"}</span>
        <button type="button" className="inline-flex items-center gap-1 text-xs text-zinc-300 hover:text-white"
          onClick={() => setRows([...rows, { id: next.current++, key: "", value: "", visible: false }])}>
          <Plus size={14} /> Add {noun}
        </button>
      </div>
      {rows.map(({ id, key, value, visible }, index) => (
        <div key={id} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto_auto] items-center gap-1">
          <input className={input} name="fieldName" required spellCheck={false} defaultValue={key}
            aria-label={noun + " name " + (index + 1)} placeholder={http ? "Authorization" : "KEY"} />
          <input className={input} name="fieldValue" required spellCheck={false} autoComplete="off"
            type={visible ? "text" : "password"} defaultValue={value} aria-label={noun + " value " + (index + 1)}
            placeholder={http ? "Bearer ${TOKEN}" : "${NAME}"} />
          <button type="button" aria-label={(visible ? "Hide " : "Show ") + noun + " " + (index + 1)}
            className="p-1.5 text-zinc-400 hover:text-white"
            onClick={() => setRows(rows.map(row => row.id === id ? { ...row, visible: !visible } : row))}>
            {visible ? <EyeOff size={15} /> : <Eye size={15} />}
          </button>
          <button type="button" aria-label={"Remove " + noun + " " + (index + 1)}
            className="p-1.5 text-zinc-400 hover:text-white" onClick={() => setRows(rows.filter(row => row.id !== id))}>
            <X size={15} />
          </button>
        </div>
      ))}
    </fieldset>
  );
}

export function readConnectionFields(data: FormData, http: boolean) {
  const keys = data.getAll("fieldName").map(k => String(k).trim());
  const values = data.getAll("fieldValue");
  if (new Set(http ? keys.map(k => k.toLowerCase()) : keys).size !== keys.length ||
    keys.some(k => !k || ["__proto__", "prototype", "constructor"].includes(k))) {
    throw new Error("Invalid or duplicate name");
  }
  return Object.fromEntries(keys.map((key, index) => [key, String(values[index])]));
}
