import type { ReasoningEffort } from "@repo/shared-types";
import { ControlledReasoningEffortPicker } from "@legioncode/client-ui";
import { useReasoningEffortSelection } from "./useReasoningEffortSelection.js";

export function ReasoningEffortPicker(props: {
  providerId: string; modelId: string; efforts: readonly ReasoningEffort[]; disabled: boolean;
}) {
  const selectionKey = `${props.providerId}:${props.modelId}`;
  const selection = useReasoningEffortSelection(props.providerId, props.modelId);
  return <ControlledReasoningEffortPicker selectionKey={selectionKey} {...selection}
    efforts={props.efforts} disabled={props.disabled} />;
}
