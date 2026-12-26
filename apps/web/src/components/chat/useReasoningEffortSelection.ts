import { useState } from "react";
import {
  loadReasoningEffortSelection,
  saveReasoningEffortSelection,
  type ReasoningEffortSelection,
} from "../../lib/model-reasoning-preferences.js";

export function useReasoningEffortSelection(
  providerId: string | null,
  modelId: string | null,
) {
  const [selection, setSelection] = useState<{
    providerId: string;
    modelId: string;
    value: ReasoningEffortSelection;
  } | null>(null);

  const value: ReasoningEffortSelection =
    selection?.providerId === providerId && selection?.modelId === modelId
      ? selection.value
      : providerId && modelId
        ? loadReasoningEffortSelection(providerId, modelId)
        : "default";

  return {
    value,
    onChange(next: ReasoningEffortSelection) {
      if (!providerId || !modelId) return;
      setSelection({ providerId, modelId, value: next });
      saveReasoningEffortSelection(providerId, modelId, next);
    },
  };
}
