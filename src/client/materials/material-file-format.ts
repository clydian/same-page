import { attachmentFormat } from "../../shared/attachments";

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
  return format?.kind === "musicxml" ? null : format;
}
