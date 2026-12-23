import { readResponseObject } from "./storage/read-response-object";
import { publicIntroDigest, publicIntroKey, publicIntroMediaKey, publicIntroMediaPrefix, publicIntroPath } from "../src/shared/public-intro-paths";
import { publicIntroSchema } from "../src/shared/public-intro";

export async function servePublicIntro(request: Request, bucket: R2Bucket | undefined): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  const headers = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
  if (request.method !== "GET" && request.method !== "HEAD") return new Response(null, { status: 405, headers });
  if (search) return new Response(null, { status: 404, headers });
  try {
    if (pathname === publicIntroPath) {
      const snapshot = await bucket?.get(publicIntroKey);
      if (!snapshot || snapshot.size > 256_000) return new Response(null, { status: 503, headers });
      const parsed = publicIntroSchema.safeParse(await snapshot.json());
      if (!parsed.success) return new Response(null, { status: 503, headers });
      headers.set("Content-Type", "application/json; charset=utf-8");
      return new Response(request.method === "HEAD" ? null : JSON.stringify(parsed.data), { headers });
    }
    const file = pathname.slice(publicIntroMediaPrefix.length);
    const digest = file.endsWith(".webp") && file.slice(0, -5);
    if (pathname.startsWith(publicIntroMediaPrefix) && digest && publicIntroDigest.test(digest)) {
      const { object, body } = await readResponseObject(request, bucket, publicIntroMediaKey + file);
      if (object?.customMetadata?.sha256 === digest && object.size <= 4_000_000) {
        headers.set("Content-Type", "image/webp");
        headers.set("Content-Length", String(object.size));
        headers.set("Cache-Control", "public, max-age=31536000, immutable");
        return new Response(body, { headers });
      }
    }
    return new Response(null, { status: 404, headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
