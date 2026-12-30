import { LockKeyhole, Radio } from "lucide-react";

const events = [
  ["17:42", "Stream opened", "Connected to the incident feed"],
  ["17:43", "Connection lost", "Last event received · #180"],
  ["17:44", "Back online", "Replay started at #181"],
  ["17:45", "Caught up", "All 412 events received in order"],
];

export default function IncidentPreview({ step }: { step: number }) {
  const count = [0, 180, 181, 412][step];
  return (
    <div className="overflow-auto">
      <div className="flex items-center gap-2 border-b border-white/10 px-4 py-2 text-xs text-zinc-400">
        <LockKeyhole size={12} /> localhost:3000/incidents
      </div>
      <div className="p-5 xl:p-8">
        <h3 className="flex items-center gap-2 text-lg font-medium">
          <Radio size={18} /> Incident timeline
        </h3>
        <div className="mt-7 flex items-baseline gap-2 text-zinc-400">
          <span className="text-4xl font-medium tracking-tight text-white tabular-nums">
            {count}
          </span>
          / 412 events
        </div>
        <div
          className="mt-5 grid grid-cols-[repeat(52,minmax(0,1fr))] gap-[2px]"
          aria-hidden
        >
          {Array.from({ length: 412 }, (_, i) => (
            <span
              key={i}
              className={`h-2 rounded-[1px] motion-safe:transition-colors ${i < count ? (i < 180 ? "bg-blue-400" : "bg-emerald-400") : "bg-zinc-800"}`}
            />
          ))}
        </div>
        <ol className="mt-9">
          {events.slice(0, step + 1).map(([time, title, detail], i) => (
            <li
              key={time}
              className="relative ml-1 border-l border-white/15 pb-6 pl-5 last:border-transparent"
            >
              <span
                className={`absolute -left-1 top-1.5 size-2 rounded-full ${["bg-blue-400", "bg-amber-400", "bg-blue-400", "bg-emerald-400"][i]}`}
              />
              <time className="float-right font-mono text-xs text-zinc-500">
                {time}
              </time>
              <p className="text-sm font-medium">{title}</p>
              <p className="mt-1 text-zinc-400">{detail}</p>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
