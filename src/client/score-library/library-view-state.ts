import { scoreFileNameKey } from "../../shared/scores";
import type { ScoreSummary } from "../../shared/scores";
import type { DriveCacheOwnerKey } from "./drive-library-cache";

export type LibrarySort = "name" | "updated" | "opened";
export type LibrarySortDirection = "asc" | "desc";
export interface LibrarySortPreference<Sort extends string> {
  sort: Sort;
  sortDirections?: Partial<Record<Sort, LibrarySortDirection>>;
}
export interface LibraryView extends LibrarySortPreference<LibrarySort> {
  search: string;
  scrollTop: number;
}

export function librarySortDirection<Sort extends string>(view: LibrarySortPreference<Sort>): LibrarySortDirection {
  return view.sortDirections?.[view.sort] ?? (view.sort === "updated" || view.sort === "opened" ? "desc" : "asc");
}

const prefix = "same-page:library-view:";
const recentPrefix = "same-page:recent-scores:";
const defaultView: LibraryView = { search: "", sort: "name", scrollTop: 0 };
const key = (owner: DriveCacheOwnerKey, choirId: string) => JSON.stringify([owner, choirId]);

export function readLibrarySessionState(owner: DriveCacheOwnerKey, choirId: string, section?: "materials") {
  try {
    return JSON.parse(window.sessionStorage.getItem(prefix + (section ? `${section}:` : "") + key(owner, choirId)) ?? "null");
  } catch { /* Storage is optional; navigation still works without it. */ }
  return null;
}

export function readSortPreference<Sort extends string>(value: { sort?: unknown; sortDirections?: Partial<Record<Sort, unknown>> } | null, choices: readonly Sort[]): LibrarySortPreference<Sort> | undefined {
  const sort = choices.find(choice => choice === value?.sort);
  if (sort === undefined) return;
  const sortDirections: Partial<Record<Sort, LibrarySortDirection>> = {};
  for (const choice of choices) {
    const direction: unknown = value?.sortDirections?.[choice];
    if (direction === "asc" || direction === "desc") sortDirections[choice] = direction;
  }
  return { sort, ...(Object.keys(sortDirections).length ? { sortDirections } : {}) };
}

export function readLibraryView(owner: DriveCacheOwnerKey, choirId: string): LibraryView {
  const value = readLibrarySessionState(owner, choirId);
  const preference = readSortPreference(value, ["name", "updated", "opened"] as const);
  if (preference && typeof value.search === "string" && Number.isFinite(value.scrollTop) && value.scrollTop >= 0) {
    return { search: value.search, scrollTop: value.scrollTop, ...preference };
  }
  return { ...defaultView };
}

export function rememberLibrarySessionState(owner: DriveCacheOwnerKey, choirId: string, view: LibrarySortPreference<string>, section?: "materials") {
  try {
    window.sessionStorage.setItem(prefix + (section ? `${section}:` : "") + key(owner, choirId), JSON.stringify(view));
  } catch { /* Optional device state. */ }
}

export function rememberLibraryView(owner: DriveCacheOwnerKey, choirId: string, view: LibraryView) {
  rememberLibrarySessionState(owner, choirId, view);
}

export function recordScoreOpened(owner: DriveCacheOwnerKey, choirId: string, scoreId: string) {
  const records = readRecentlyOpened(owner, choirId);
  records[scoreId] = Date.now();
  const bounded = Object.fromEntries(
    Object.entries(records).sort((a, b) => b[1] - a[1]).slice(0, 500),
  );
  try {
    window.localStorage.setItem(recentPrefix + key(owner, choirId), JSON.stringify(bounded));
  } catch { /* Optional device state. */ }
}

function readRecentlyOpened(owner: DriveCacheOwnerKey, choirId: string): Record<string, number> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(recentPrefix + key(owner, choirId)) ?? "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) {
      return Object.fromEntries(Object.entries(value).filter(
        (entry): entry is [string, number] =>
          typeof entry[1] === "number" && Number.isFinite(entry[1]),
      ));
    }
  } catch { /* Optional device state. */ }
  return {};
}

export function selectLibraryScores(
  scores: ScoreSummary[], search: string, sort: LibrarySort,
  owner: DriveCacheOwnerKey, choirId: string,
  direction: LibrarySortDirection = sort === "name" ? "asc" : "desc",
) {
  const query = scoreFileNameKey(search.trim());
  const opened = sort === "opened" ? readRecentlyOpened(owner, choirId) : {};
  return scores
    .filter((score) => scoreFileNameKey(score.fileName).includes(query))
    .sort((a, b) => {
      const order = direction === "asc" ? 1 : -1;
      const difference = sort === "updated" ? a.updatedAt - b.updatedAt
        : sort === "opened" ? (opened[a.id] ?? 0) - (opened[b.id] ?? 0) : 0;
      const name = compareLibraryNames(a.fileName, b.fileName) || a.id.localeCompare(b.id);
      return difference * order || name * (sort === "name" ? order : 1);
    });
}

export function compareLibraryNames(left: string, right: string) {
  return left.localeCompare(right, "zh-CN", { numeric: true });
}

// A session becoming available after page reload is not logout: keep device state
// across that transition. Call this only after an explicit logout succeeds.
export function clearLibraryDeviceState() {
  for (const [storageName, ownedPrefix] of [
    ["sessionStorage", prefix], ["localStorage", recentPrefix], ["localStorage", "same-page:last-drive:"],
  ] as const) {
    try {
      const storage = window[storageName];
      for (let index = storage.length - 1; index >= 0; index--) {
        const storageKey = storage.key(index);
        if (storageKey?.startsWith(ownedPrefix)) storage.removeItem(storageKey);
      }
    } catch { /* Storage can be unavailable in private browsing. */ }
  }
}
