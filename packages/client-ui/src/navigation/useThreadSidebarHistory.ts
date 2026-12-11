import { useEffect, useRef, useState } from "react";
import type { ThreadSidebarReadModel } from "@legioncode/sdk";

const HISTORY_LIMIT = 50;

export function useThreadSidebarHistory(
  model: ThreadSidebarReadModel,
  onSelect: (selectionId: string) => void,
) {
  const selected = model.selectedSelectionId;
  const [history, setHistory] = useState<{ visits: string[]; index: number }>({
    visits: [],
    index: -1,
  });
  const navigation = useRef<{ selectionId: string; index: number } | null>(
    null,
  );

  useEffect(() => {
    if (!selected) return;
    const destination = navigation.current;
    navigation.current = null;
    setHistory((previous) => {
      if (
        destination?.selectionId === selected &&
        previous.visits[destination.index] === selected
      ) {
        return { ...previous, index: destination.index };
      }
      if (previous.visits[previous.index] === selected) return previous;
      const visits = [
        ...previous.visits.slice(0, previous.index + 1),
        selected,
      ].slice(-HISTORY_LIMIT);
      return { visits, index: visits.length - 1 };
    });
  }, [selected]);

  const available = new Set(model.pinned.map((item) => item.selectionId));
  for (const group of model.workspaceGroups) {
    for (const item of group.threads) available.add(item.selectionId);
  }

  function destinationIn(direction: -1 | 1): number | undefined {
    if (model.status !== "ready") return undefined;
    const start =
      selected === null && direction === -1
        ? history.index
        : history.index + direction;
    for (
      let index = start;
      index >= 0 && index < history.visits.length;
      index += direction
    ) {
      const selectionId = history.visits[index];
      if (selectionId && selectionId !== selected && available.has(selectionId))
        return index;
    }
  }

  function actionFor(index: number | undefined): (() => void) | undefined {
    if (index === undefined) return undefined;
    const selectionId = history.visits[index];
    if (!selectionId) return undefined;
    return () => {
      navigation.current = { selectionId, index };
      onSelect(selectionId);
    };
  }

  return {
    select: (selectionId: string) => {
      navigation.current = null;
      onSelect(selectionId);
    },
    back: actionFor(destinationIn(-1)),
    forward: selected === null ? undefined : actionFor(destinationIn(1)),
  };
}
