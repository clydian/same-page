import { expect, it } from "vitest";
import type { MaterialEntry } from "../../shared/drive-materials";
import { clearLibraryDeviceState, readLibraryView, rememberLibraryView } from "../score-library/library-view-state";
import { readMaterialsSort, rememberMaterialsSort, sortMaterials } from "./materials-view-state";

it("groups mixed materials by product type and sorts names numerically within each format", () => {
  const entries = [
    { name: "图 10.JPG", kind: "file" }, { name: "链接 10", kind: "link", url: "https://example.org/info.pdf" },
    { name: "A.pdf", kind: "file" }, { name: "Z 文件夹", kind: "folder" },
    { name: "图 2.webp", kind: "file" }, { name: "链接 2.png", kind: "link", url: "https://example.org/map.jpg" },
    { name: "图 1.png", kind: "file" },
  ] satisfies { name: string; kind: MaterialEntry["kind"]; url?: string }[];
  const items = entries.map((entry, index): MaterialEntry => ({
    id: String(index), parentId: null, scoreId: null, text: null, url: null, sizeBytes: 0, updatedAt: index, ...entry,
  }));
  const format = sortMaterials(items, { sort: "format" }, item => item.name);
  expect(format.map(item => item.name)).toEqual([
    "Z 文件夹", "A.pdf", "图 1.png", "图 2.webp", "图 10.JPG", "链接 2.png", "链接 10",
  ]);
  const manual = sortMaterials(items, { sort: "manual" }, item => item.name);
  expect(manual).toEqual([items[3], ...items.filter((_, index) => index !== 3)]);
  expect(items.map(item => item.name)).toEqual(entries.map(item => item.name));
});

it("remembers the materials order per drive and account independently of the score view", () => {
  const owner = "user:materials-test";
  const drive = "library-preference";
  rememberLibraryView(owner, drive, { search: "排练", sort: "opened", scrollTop: 10 });
  expect(readMaterialsSort(owner, drive)).toEqual({ sort: "format" });
  const preference = { sort: "updated", sortDirections: { updated: "asc" } } as const;
  rememberMaterialsSort(owner, drive, preference);
  expect(readMaterialsSort(owner, drive)).toEqual(preference);
  expect(readLibraryView(owner, drive)).toMatchObject({ search: "排练", sort: "opened", scrollTop: 10 });
  expect(readMaterialsSort(owner, "another-drive")).toEqual({ sort: "format" });
  expect(readMaterialsSort("user:other", drive)).toEqual({ sort: "format" });
  clearLibraryDeviceState();
  expect(readMaterialsSort(owner, drive)).toEqual({ sort: "format" });
});
