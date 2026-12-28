import type { MaterialDirectory, MaterialEntry } from "../../shared/drive-materials";

export function sameOrder(items: MaterialEntry[], ids: string[]) {
  return items.length === ids.length && items.every((item, i) => item.id === ids[i]);
}

// Apply a confirmed write only to its own baseline. Preserve newer metadata.
export function applyOrder(directory: MaterialDirectory, previous: string[], order: string[]) {
  if (!sameOrder(directory.items, previous)) return directory;
  const entries = new Map(directory.items.map(item => [item.id, item]));
  return { ...directory, items: order.map(id => entries.get(id)!) };
}
