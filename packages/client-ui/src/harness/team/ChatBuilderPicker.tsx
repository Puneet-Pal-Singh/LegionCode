import { ProviderIcon } from "../../provider/ProviderIcon.js";
import { matchesName } from "./assignments.js";
import type { ChatBuilder, ChatLead } from "./TeamPlanner.js";

function sameRoute(a: ChatLead, b: ChatLead) {
  return a.source === b.source && a.accountId === b.accountId && a.modelId === b.modelId;
}

export function ChatBuilderPicker({ current, builders, expected, changing, select }: {
  current?: ChatLead;
  builders: readonly ChatBuilder[];
  expected?: string;
  changing: boolean;
  select: (builder: ChatBuilder) => void;
}) {
  const active = current && builders.find(builder => sameRoute(builder, current));
  const matches = (route: ChatLead) => !!expected &&
    [route.source, route.modelId].some(value => matchesName(value, expected));
  const suggested = builders.filter(matches);
  const mismatch = expected && (!current || !matches(current));

  return <div className="grid min-w-0 gap-2">
    <label className="flex min-w-0 items-center gap-2">
      {current && <ProviderIcon providerId={current.source === "antigravity" ? "gemini" : current.source} />}
      <span className="shrink-0 text-zinc-400">Chat model</span>
      {builders.length ? <select value={active?.key ?? ""} disabled={changing}
        className="min-w-0 flex-1 rounded-lg bg-zinc-800 px-2 py-2 text-zinc-100"
        onChange={event => {
          const choice = builders.find(builder => builder.key === event.target.value);
          if (choice) select(choice);
        }}>
        {!active && <option value="" disabled>{current ? current.source + " · " + current.modelId : "Choose a model"}</option>}
        {builders.map(builder => <option key={builder.key} value={builder.key}>{builder.label}</option>)}
      </select> : current && <strong className="min-w-0 break-all font-medium">{current.source} · {current.modelId}</strong>}
    </label>
    {changing && <span role="status">Switching chat model…</span>}
    {mismatch && !changing && <div className="flex flex-wrap items-center gap-2 text-amber-300">
      <span>Requested {expected}. Confirm the chat model before sending.</span>
      {suggested.length === 1 && suggested[0] && <button type="button"
        className="max-w-full truncate rounded-md bg-white/10 px-2 py-1 text-zinc-100 hover:bg-white/15"
        onClick={() => { if (suggested[0]) select(suggested[0]); }}>Use {suggested[0].label}</button>}
    </div>}
  </div>;
}
