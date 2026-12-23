import { defaultSharedLayers } from "./annotations";

export const MAX_INITIAL_SHARED_LAYERS = 32;

// Only new drives use the new E label. Existing names belong to each drive.
export const satbLayers = defaultSharedLayers.map(layer =>
  layer.slot === "E" ? { ...layer, name: "Everyone" } : layer,
);
