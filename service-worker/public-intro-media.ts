import { publicIntroDigest, publicIntroMediaPrefix } from "../src/shared/public-intro-paths";

export function isPublicIntroMedia(url: URL) {
  return !url.search && url.pathname.startsWith(publicIntroMediaPrefix) && url.pathname.endsWith(".webp")
    && publicIntroDigest.test(url.pathname.slice(publicIntroMediaPrefix.length, -5));
}

// Each URL names immutable bytes. Keep this cache outside the application
// shell, so publishing new posters cannot change any app release resources.
export async function publicIntroMedia(request: Request, waitUntil: (work: Promise<unknown>) => void) {
  const cache = await caches.open("same-page-public-intro-media-v1").catch(() => undefined);
  const cached = await cache?.match(request.url).catch(() => undefined);
  if (cached) return cached;
  const response = await fetch(new Request(request, { credentials: "omit", redirect: "error" }));
  if (cache && response.status === 200 && response.headers.get("Content-Type") === "image/webp") {
    const copy = response.clone();
    waitUntil((async () => {
      await cache.put(request.url, copy);
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - 64)).map(key => cache.delete(key)));
    })().catch(() => { /* A storage error does not invalidate the network image. */ }));
  }
  return response;
}
