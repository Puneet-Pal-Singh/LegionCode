import { useState } from "react";
import type { ReasoningEffort } from "@repo/shared-types";
import { ControlledReasoningEffortPicker } from "@legioncode/client-ui";
import { loadReasoningEffortSelection, saveReasoningEffortSelection, type ReasoningEffortSelection } from "../../lib/model-reasoning-preferences";

export function ReasoningEffortPicker(props: {
  providerId: string; modelId: string; efforts: readonly ReasoningEffort[]; disabled: boolean;
}) {
  const selectionKey = `${props.providerId}:${props.modelId}`;
  const [selection, setSelection] = useState<{ key: string; value: ReasoningEffortSelection } | null>(null);
  const stored = loadReasoningEffortSelection(props.providerId, props.modelId);
  const selected = selection?.key === selectionKey ? selection.value : stored;
  return <ControlledReasoningEffortPicker selectionKey={selectionKey} value={selected}
    efforts={props.efforts} disabled={props.disabled} onChange={(value) => {
      setSelection({ key: selectionKey, value });
      saveReasoningEffortSelection(props.providerId, props.modelId, value);
    }} />;
}
