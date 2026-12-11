import { useEffect, useState } from "react";
import { sourceLocale, useAppLocale } from "../../i18n";
import { publicIntroSchema } from "../../shared/public-intro";
import { publicIntroPath } from "../../shared/public-intro-paths";

const cacheName = "same-page-public-intro-v1";

async function readSnapshot(response?: Response) {
  if (response?.status !== 200 || response.redirected || !response.headers.get("Content-Type")?.startsWith("application/json")) return;
  const snapshot = publicIntroSchema.safeParse(await response.json());
  if (snapshot.success) return snapshot.data;
}

async function loadIntro(signal: AbortSignal) {
  try {
    const response = await fetch(publicIntroPath, {
      cache: "no-store", credentials: "omit", redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(3500)]),
    });
    const snapshot = await readSnapshot(response);
    if (snapshot) {
      void (async () => {
        const save = async () => {
          const cache = await caches.open(cacheName);
          const last = await readSnapshot(await cache.match(publicIntroPath)).catch(() => undefined);
          if (!last || last.revision < snapshot.revision) {
            await cache.put(publicIntroPath, Response.json(snapshot));
          }
        };
        // An older request may finish after a newer publication in another tab.
        if (navigator.locks) await navigator.locks.request(cacheName, save);
        else await save();
      })().catch(() => { /* Storage eviction or quota must not block the live introduction. */ });
      return snapshot;
    }
  } catch { /* Try the last validated public snapshot on a network failure. */ }
  if (signal.aborted) return;
  try {
    const cache = await caches.open(cacheName);
    return await readSnapshot(await cache.match(publicIntroPath));
  } catch { /* With no usable storage, the introduction requires a connection. */ }
}

export function useProductIntro() {
  const { locale } = useAppLocale();
  const [attempt, setAttempt] = useState(0);
  const [loaded, setLoaded] = useState<{ snapshot: Awaited<ReturnType<typeof loadIntro>> }>();
  useEffect(() => {
    let controller: AbortController;
    const refresh = () => {
      controller?.abort();
      controller = new AbortController();
      const { signal } = controller;
      void loadIntro(signal).then(result => {
        if (!signal.aborted) setLoaded(current => ({ snapshot: result ?? current?.snapshot }));
      });
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) refresh(); };
    const revisit = () => { if (document.visibilityState === "visible") refresh(); };
    refresh();
    window.addEventListener("pageshow", restore);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", revisit);
    return () => {
      controller.abort();
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", revisit);
    };
  }, [attempt]);
  const locales = loaded?.snapshot?.locales;
  return {
    content: locales?.[locale] ?? locales?.[sourceLocale],
    pending: !loaded,
    retry: () => {
      setLoaded(undefined);
      setAttempt(current => current + 1);
    },
  };
}
