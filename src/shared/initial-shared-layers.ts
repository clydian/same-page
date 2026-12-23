import { defaultSharedLayers } from "./annotations";

export const MAX_INITIAL_SHARED_LAYERS = 32;
const colors = ["#d97706", "#16a34a", "#0891b2", "#2563eb", "#9333ea"];

// Keep the original slots and leave every existing drive's settings untouched.
export const satbLayers = defaultSharedLayers.map(layer => ({
  ...layer,
  name: layer.slot === "E" ? "Everyone" : layer.name,
  defaultColor: colors[layer.sortOrder],
}));
