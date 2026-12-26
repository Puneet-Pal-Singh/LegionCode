import { useMemo } from "react";
import { ChevronRight, Users } from "lucide-react";
import { suggestAssignments } from "./assignments.js";
import type { TeamProfile } from "./teamProfileStore.js";
import { ModelRoute } from "./ModelRoute.js";
import { formatModelDisplayName } from "../../provider/modelDisplayName.js";

const labels = { codex: "Codex", claude: "Claude Code", opencode: "OpenCode", antigravity: "Antigravity", gemini: "Gemini" };

function requested(token: string, profiles: readonly TeamProfile[]) {
  const saved = profiles.find(profile => profile.name.toLowerCase() === token);
  if (saved) return [{ source: saved.harness, name: saved.name, detail: saved.harness + " · " + saved.modelId }];
  const [alias, harness] = token.split(":");
  if (!alias) return [];
  const source = harness ?? alias;
  if (!Object.hasOwn(labels, source)) return [];
  const brand = labels[source as keyof typeof labels];
  const name = harness ? formatModelDisplayName({ id: alias, name: alias }) : brand;
  return [{ source, name, detail: harness ? brand + " · " + alias : brand }];
}

// This is a preview of the user's request. Resolve live accounts in the planner.
export function RequestedModels({ input, profiles, focused, open }: {
  input: string; profiles: readonly TeamProfile[]; focused: boolean; open: () => void;
}) {
  const roles = useMemo(() => suggestAssignments(input, [], profiles), [input, profiles]);
  const builder = roles.builderProfile?.name.toLowerCase() ?? roles.builder;
  const build = { role: "Build", models: builder ? requested(builder, profiles) : [] };
  const review = { role: "Review", models: roles.unresolved.flatMap(token => requested(token, profiles)).slice(0, 4) };
  const visible = focused && (build.models.length > 0 || review.models.length > 0);
  return <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2 text-xs">
    {visible && <ModelRoute steps={roles.reviewFirst ? [review, build] : [build, review]} />}
    {roles.freeReview && <span className="text-amber-300">Free review required</span>}
    <button type="button" onMouseDown={event => event.preventDefault()} onClick={open} aria-label="Choose agents for this request"
      className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-blue-300 hover:bg-white/10">
      {!visible && <Users size={14} aria-hidden />} {visible ? "Check assignments" : "Choose agents"}
      <ChevronRight size={13} aria-hidden />
    </button>
  </div>;
}
