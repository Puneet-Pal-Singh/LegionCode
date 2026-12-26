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
    <div className="mt-1 min-w-0 w-full py-2">
      <WorkflowTimeline
        segments={segments}
        onArtifactOpen={onArtifactOpen}
        showThinkingState={showThinkingState}
        streamingAnswer={streamingAnswer}
      />
    </div>
  );
}
