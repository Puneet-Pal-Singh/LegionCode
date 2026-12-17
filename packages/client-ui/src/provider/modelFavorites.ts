import { useMemo } from "react";
import { z } from "zod";
import { preferenceStore } from "../settings/preferenceStore.js";

// The same model ID can be served by several independent providers.
const favorites = preferenceStore<readonly string[]>(
  "legioncode:model-favorites",
  [],
  (raw) => z.array(z.string()).parse(JSON.parse(raw)),
);
const key = (provider: string, model: string) => JSON.stringify([provider, model]);

export function useModelFavorites() {
  const saved = favorites.useValue();
  return useMemo(() => {
    const ids = new Set(saved);
    return (provider: string, model: string) => ids.has(key(provider, model));
  }, [saved]);
}

export function toggleModelFavorite(provider: string, model: string) {
  const id = key(provider, model);
  const next = new Set(favorites.read());
  if (!next.delete(id)) next.add(id);
  favorites.write([...next]);
}
