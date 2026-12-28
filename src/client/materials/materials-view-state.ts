import type { MaterialEntry } from "../../shared/drive-materials";
import type { DriveCacheOwnerKey } from "../score-library/drive-library-cache";
import {
  compareLibraryNames, librarySortDirection, readLibrarySessionState, readSortPreference,
  rememberLibrarySessionState, type LibrarySortPreference,
} from "../score-library/library-view-state";
import { materialCategory } from "./material-file-format";

const sorts = ["format", "name", "updated", "manual"] as const;
export type MaterialsSort = typeof sorts[number];
export type MaterialsSortPreference = LibrarySortPreference<MaterialsSort>;

export function readMaterialsSort(owner: DriveCacheOwnerKey, choirId: string): MaterialsSortPreference {
  return readSortPreference(readLibrarySessionState(owner, choirId, "materials"), sorts) ?? { sort: "format" };
}

export function rememberMaterialsSort(owner: DriveCacheOwnerKey, choirId: string, preference: MaterialsSortPreference) {
  rememberLibrarySessionState(owner, choirId, preference, "materials");
}

const categories = ["folder", "pdf", "image", "audio", "text", "link", "file"] as const;

export function sortMaterials(items: MaterialEntry[], preference: MaterialsSortPreference, displayName: (entry: MaterialEntry) => string) {
  const { sort } = preference;
  if (sort === "manual") return items.slice();
  const direction = librarySortDirection(preference) === "asc" ? 1 : -1;
  return items.map(item => {
    const category = materialCategory(item);
    const extension = category === "file" ? item.name.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? "" : "";
    return { item, name: displayName(item), category, extension };
  }).sort((a, b) => {
    const foldersFirst = Number(b.item.kind === "folder") - Number(a.item.kind === "folder");
    if (foldersFirst) return foldersFirst;
    if (sort === "format") {
      const format = categories.indexOf(a.category) - categories.indexOf(b.category) || compareLibraryNames(a.extension, b.extension);
      if (format) return format;
    }
    if (sort === "updated") {
      const time = (a.item.updatedAt - b.item.updatedAt) * direction;
      if (time) return time;
    }
    const nameDirection = sort === "updated" ? 1 : direction;
    return compareLibraryNames(a.name, b.name) * nameDirection || a.item.id.localeCompare(b.item.id);
  }).map(({ item }) => item);
}
