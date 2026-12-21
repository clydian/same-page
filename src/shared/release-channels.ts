import { z } from "zod";
export const releaseIdSchema = z.string().regex(/^[a-f0-9]{40}$/);
export const releaseChannelSchema = z.enum(["stable", "beta"]);
export type ReleaseChannel = z.infer<typeof releaseChannelSchema>;
export const releaseContract = "same-page-storage-v15-sync-v1";
export const releasePrefix = (id: string) => `/_releases/${id}/`;
export const releaseTargetSchema = z.object({
  channel: releaseChannelSchema,
  intent: z.string().max(64),
  revision: z.number().int().nonnegative(),
  target: releaseIdSchema,
  backend: z.string(),
  contract: z.literal(releaseContract),
});
export type ReleaseTarget = z.infer<typeof releaseTargetSchema>;
export const releaseSelectionSchema = z.object({ channel: releaseChannelSchema, intent: z.uuid() });
export const releasePromotionSchema = z.object({ id: z.uuid(), expectedBeta: releaseIdSchema, expectedRevision: z.number().int().positive() });
export const releaseFileSchema = z.object({ sha256: z.string().regex(/^[a-f0-9]{64}$/), bytes: z.number().int().nonnegative(), contentType: z.string().max(100) });
const alphaDirectory = "third-party/alphatab/";
const alphaFile = /^(third-party\/alphatab\/[a-f0-9]{40}-([a-f0-9]{64}))(?:\.tgz|\.json|-LICENSE\.txt|-LICENSE\.header\.txt)$/;
const alphaParts = [
  [".tgz", "application/gzip"], [".json", "application/json"],
  ["-LICENSE.txt", "text/plain"], ["-LICENSE.header.txt", "text/plain"],
] as const;

export const releaseManifestSchema = z.object({
  alphaTabSources: z.literal("shared-v1").optional(),
  probeDigest: z.string().regex(/^[a-f0-9]{64}$/),
  storageDigest: z.string().regex(/^[a-f0-9]{64}$/),
  buildId: releaseIdSchema, contract: z.literal(releaseContract),
  files: z.record(z.string().regex(/^(?!.*(?:^|\/)\.\.?\/)[a-zA-Z0-9_./@-]+$/), releaseFileSchema),
}).refine(({ alphaTabSources, files }) => {
  if (!alphaTabSources) return true;
  const names = Object.keys(files).filter(name => name.startsWith(alphaDirectory));
  return names.length > 0 && names.every(name => {
    const match = alphaFile.exec(name);
    if (!match) return false;
    const [, stem, archiveDigest] = match;
    return files[stem + ".tgz"]?.sha256 === archiveDigest && alphaParts.every(([suffix, mime]) => {
      const entry = files[stem + suffix];
      return entry?.bytes > 0 && entry.contentType === mime;
    });
  });
}, "Invalid shared alphaTab source set");
export type ReleaseManifest = z.infer<typeof releaseManifestSchema>;

// Only called with a verified seal. The complete quartet determines the key,
// including the notices even when the archive itself has not changed.
export async function sharedAlphaTabKey(release: ReleaseManifest, file: string) {
  const match = release.alphaTabSources === "shared-v1" && alphaFile.exec(file);
  if (!match) return null;
  const identity = alphaParts.map(([suffix]) => {
    const path = match[1] + suffix;
    const entry = release.files[path];
    return [path, entry.sha256, entry.bytes, entry.contentType];
  });
  const bytes = new TextEncoder().encode(JSON.stringify(identity));
  return `alphatab/v1/${await releaseSha256(Uint8Array.from(bytes).buffer)}/${file}`;
}

export async function releaseSha256(bytes: ArrayBuffer) {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
}
