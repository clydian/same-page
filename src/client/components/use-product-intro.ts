import { useEffect, useMemo, useState } from "react";
import { useAppLocale, useMessages } from "../../i18n";
import { productIntro, publicIntroSchema } from "../../shared/public-intro";
import { publicIntroPath } from "../../shared/public-intro-paths";

const images = import.meta.glob<string>("../assets/home/*.webp", { eager: true, query: "?url", import: "default" });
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
  } catch { /* The built-in snapshot remains available without persistent storage. */ }
}

export function useProductIntro(enabled = true) {
  const { locale } = useAppLocale();
  const t = useMessages("entry");
  const [loaded, setLoaded] = useState<{ snapshot: Awaited<ReturnType<typeof loadIntro>> }>();
  useEffect(() => {
    if (!enabled) return;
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
    refresh();
    window.addEventListener("pageshow", restore);
    return () => {
      controller.abort();
      window.removeEventListener("pageshow", restore);
    };
  }, [enabled]);
  const bundled = useMemo(() => productIntro(t, name => images["../assets/home/" + name], locale), [t, locale]);
  return {
    bundled,
    content: (enabled ? loaded?.snapshot?.locales[locale] : undefined) ?? bundled,
    pending: enabled && !loaded,
  };
}
