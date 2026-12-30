import type {
  ToolActivitySegment,
} from "@legioncode/sdk";
import { WorkflowTimeline } from "./WorkflowTimeline.js";
import type { ArtifactOpenHandler } from "../artifactOpen.js";

interface WorkflowDisclosureProps {
  showThinkingState: boolean;
  streamingAnswer?: boolean;
  segments: readonly ToolActivitySegment[];
  onArtifactOpen?: ArtifactOpenHandler;
}

export function WorkflowDisclosure({
  showThinkingState,
  streamingAnswer,
  segments,
  onArtifactOpen,
}: WorkflowDisclosureProps) {
  return (
    <div className="min-w-0 w-full py-0.5">
      <WorkflowTimeline
        segments={segments}
        onArtifactOpen={onArtifactOpen}
        showThinkingState={showThinkingState}
        streamingAnswer={streamingAnswer}
      />
    </div>
  );
}
