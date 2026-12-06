import { attachmentFormat } from "../../shared/attachments";
import type { MaterialEntry } from "../../shared/drive-materials";

type MaterialCategory = "folder" | "pdf" | "image" | "audio" | "text" | "link" | "file";

const rasterTypes = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif",
} as const;

export function materialFileFormat(name: string) {
  const extension = name.match(/\.([^.]+)$/)?.[1].toLowerCase();
  if (!extension) return null;
  if (Object.hasOwn(rasterTypes, extension)) {
    return { kind: "image", contentType: rasterTypes[extension as keyof typeof rasterTypes] } as const;
  }
  if (extension === "txt") return { kind: "text", contentType: "text/plain" } as const;
  const format = attachmentFormat(name);
  if (!format || format.kind === "musicxml") return null;
  return { kind: format.kind, contentType: format.contentType };
}

export function materialCategory(entry: MaterialEntry): MaterialCategory {
  if (entry.kind === "score") return "pdf";
  if (entry.kind !== "file") return entry.kind;
  const format = materialFileFormat(entry.name)?.kind;
  if (format === "markdown") return "text";
  if (/\.(apng|bmp|heic|heif|ico|svg|tiff?)$/i.test(entry.name)) return "image";
  return format ?? "file";
}
