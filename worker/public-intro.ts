import {
  publicIntroDigest, publicIntroKey, publicIntroMediaKey, publicIntroMediaLimit, publicIntroMediaPrefix,
  publicIntroPath, publicIntroPointerKey, publicIntroSnapshotKey, publicIntroSnapshotLimit,
} from "../src/shared/public-intro-paths";
import { publicIntroPointerSchema, publicIntroSchema } from "../src/shared/public-intro";

export async function servePublicIntro(request: Request, bucket: R2Bucket | undefined): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers });
  if (search) return new Response(null, { status: 404, headers });
  try {
    if (pathname === publicIntroPath) {
      const pointerObject = await bucket?.get(publicIntroPointerKey);
      if (pointerObject && pointerObject.size > 1024) return new Response(null, { status: 503, headers });
      const pointer = pointerObject ? publicIntroPointerSchema.parse(await pointerObject.json()) : null;
      // Preserve the v1 response for clients issued before the pointer existed.
      const key = pointer ? publicIntroSnapshotKey + pointer.snapshot + ".json" : publicIntroKey;
      const snapshot = await bucket?.get(key);
      if (!snapshot || snapshot.size > publicIntroSnapshotLimit) return new Response(null, { status: 503, headers });
      const parsed = publicIntroSchema.parse(await snapshot.json());
      if (pointer && (parsed.revision !== pointer.revision || parsed.source !== pointer.source)) {
        return new Response(null, { status: 503, headers });
      }
      headers.set("Content-Type", "application/json; charset=utf-8");
      return new Response(request.method === "HEAD" ? null : JSON.stringify(parsed), { headers });
    }
    const file = pathname.slice(publicIntroMediaPrefix.length);
    const digest = file.endsWith(".webp") && file.slice(0, -5);
    if (pathname.startsWith(publicIntroMediaPrefix) && digest && publicIntroDigest.test(digest)) {
      const object = await bucket?.get(publicIntroMediaKey + file);
      if (object?.customMetadata?.sha256 === digest && object.size <= publicIntroMediaLimit) {
        headers.set("Content-Type", "image/webp");
        headers.set("Content-Length", String(object.size));
        headers.set("Cache-Control", "public, max-age=31536000, immutable");
        return new Response(request.method === "HEAD" ? null : object.body, { headers });
      }
    }
    return new Response(null, { status: 404, headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
