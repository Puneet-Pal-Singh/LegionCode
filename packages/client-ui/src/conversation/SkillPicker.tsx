import { useEffect, useId, useState, type KeyboardEvent } from "react";

type Choice = { name: string; description: string; source: string; scope: string };
export type LoadSkills = () => Promise<Choice[]>;

export function useSkillPicker(
  load: LoadSkills | undefined, input: string, caret: number, focused: boolean,
  insert: (value: string, position: number) => void,
) {
  const id = useId();
  const [dismissed, dismiss] = useState("");
  const [navigation, navigate] = useState({ key: "", index: 0 });
  const [result, setResult] = useState<{ load: LoadSkills; choices?: Choice[] }>();
  const match = focused && load && /(?:^|[\s([{])\$([a-zA-Z0-9-]{0,64})$/.exec(input.slice(0, caret));
  const token = match ? match[1]! : "";
  // Dollar amounts and conventional shell variables should leave Enter alone.
  const query = token.toLowerCase();
  const key = match && !/^(?:\d+[kKmM]?|[A-Z][A-Z0-9]*)$/.test(token) ? caret + ":" + query : "";
  const open = Boolean(key && dismissed !== key);

  useEffect(() => {
    if (!key) dismiss("");
  }, [key]);
  useEffect(() => {
    if (!open || !load) {
      setResult(undefined);
      return;
    }
    let active = true;
    void load().then(
      choices => { if (active) setResult({ load, choices }); },
      () => { if (active) setResult({ load }); },
    );
    return () => { active = false; };
  }, [open, load]);

  const current = result?.load === load ? result : undefined;
  const choices = (current?.choices ?? []).filter(item =>
    [item.name, item.description, item.source].some(field => field.toLowerCase().includes(query)))
    .sort((a, b) => Number(b.name.startsWith(query)) - Number(a.name.startsWith(query)));
  const index = navigation.key === key && navigation.index < choices.length ? navigation.index : 0;
  const activeId = open && choices[index] ? id + "-" + index : undefined;
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  function select(choice: Choice) {
    const prefix = input.slice(0, caret - query.length) + choice.name + " ";
    const suffix = input.slice(caret).replace(/^[a-zA-Z0-9-]* ?/, "");
    insert(prefix + suffix, prefix.length);
  }

  function handle(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (!open || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
    if (event.key === "Escape") dismiss(key);
    else if (!current && event.key === "Enter") {
      event.preventDefault();
      return true;
    } else if (!choices.length) return false;
    else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      navigate({ key, index: (index + delta + choices.length) % choices.length });
    } else if (event.key === "Tab" || event.key === "Enter") select(choices[index]!);
    else return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  return {
    handle, activeId, listId: open ? id : undefined,
    popup: open && (
      <div className="ui-surface-popover absolute inset-x-5 bottom-full z-30 mb-2 overflow-hidden p-2">
        <div className="px-2 py-1 text-xs text-zinc-400">Skills · ↑↓ navigate · Tab or Enter select · Esc close</div>
        {!choices.length && <div role="status" className="p-2 text-sm text-zinc-400">
          {!current ? "Loading skills…" : !current.choices ? "Skills unavailable" : "No matching enabled skills"}
        </div>}
        <div id={id} role="listbox" aria-label="Skills" className="max-h-64 overflow-auto">
          {choices.map((choice, i) => (
            <button key={choice.name} type="button" role="option" id={id + "-" + i}
              aria-selected={index === i} tabIndex={-1}
              onMouseDown={event => event.preventDefault()} onClick={() => select(choice)}
              className={"block w-full rounded-md px-2.5 py-2 text-left text-sm hover:bg-white/5 " +
                (index === i ? "bg-white/10 text-white" : "text-zinc-300")}>
              <span className="float-right text-xs text-zinc-400">{choice.scope} · {choice.source}</span>
              <strong className="font-medium">${choice.name}</strong>
              <span className="block truncate text-xs text-zinc-400">{choice.description}</span>
            </button>
          ))}
        </div>
      </div>
    ),
  };
}
