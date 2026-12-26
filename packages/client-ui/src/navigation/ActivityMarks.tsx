import { SquareDashed } from "lucide-react";
import type { ActivityContext } from "@repo/platform-protocol";
import { harnessLabels } from "../harness/HarnessConnectionSetup.js";
import { ProviderIcon } from "../provider/ProviderIcon.js";

type Harness = NonNullable<ActivityContext["harness"]>;

export function activityHarnessName(harness: Harness) {
  return harness === "native" ? "LegionCode Native" : harnessLabels[harness];
}

export function ActivityHarnessMark({ harness }: { harness: Harness }) {
  return (
    <span aria-hidden title={activityHarnessName(harness)} className="inline-flex shrink-0 opacity-65 group-hover:opacity-90">
      <ProviderIcon providerId={harness === "native" ? "axis" : harness} className="size-4! [&>svg]:size-4" />
    </span>
  );
}

const tones = [
  "bg-sky-400/15 text-sky-300", "bg-amber-400/15 text-amber-300",
  "bg-violet-400/15 text-violet-300", "bg-teal-400/15 text-teal-300",
  "bg-rose-400/15 text-rose-300", "bg-indigo-400/15 text-indigo-300",
];

export function ActivityProjectMark({ label }: { label: string }) {
  const name = label.split("/").at(-1)?.trim() ?? "";
  const words = name.match(/[\p{L}\p{N}]+/gu);
  if (!words || label === "No project") return <SquareDashed size={16} aria-hidden className="shrink-0" />;
  const letters = words.length > 1 ? words.slice(0, 2).map(word => Array.from(word)[0]).join("") : words[0]!;
  const initials = Array.from(letters.toUpperCase()).slice(0, 2).join("");
  let hash = 0;
  for (const char of name.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return (
    <span aria-hidden className={`grid size-4 shrink-0 place-items-center overflow-hidden rounded-[4px] text-[9px] font-semibold leading-none ${tones[hash % tones.length]}`}>
      {initials}
    </span>
  );
}
