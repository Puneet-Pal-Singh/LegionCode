import type {
  ToolActivitySegment,
  TurnWorkflowProjection,
} from "@legioncode/sdk";
import { WorkflowTimeline } from "./WorkflowTimeline.js";
import type { TurnDiffPayload } from "@legioncode/sdk";
import type { ArtifactOpenHandler } from "../artifactOpen.js";

interface WorkflowDisclosureProps {
  projection: TurnWorkflowProjection;
  segments: readonly ToolActivitySegment[];
  turnDiff: TurnDiffPayload | null;
  onArtifactOpen?: ArtifactOpenHandler;
}

export function WorkflowDisclosure({
  projection,
  segments,
  turnDiff,
  onArtifactOpen,
}: WorkflowDisclosureProps) {
  return (
    <div className="mt-1 min-w-0 w-full py-2">
      <WorkflowTimeline
        segments={segments}
        turnDiff={turnDiff}
        onArtifactOpen={onArtifactOpen}
        showThinkingState={!projection.terminal && !projection.assistantText.trim()}
      />
    </div>
  );
}
