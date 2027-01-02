import { useCallback, useEffect, useMemo, useState } from "react";

export type ReaderLayout = "page" | "continuous";

type ReaderPreferences = {
  layout: ReaderLayout;
  page: number;
};

const defaultPreferences: ReaderPreferences = {
  layout: "page",
  page: 1,
};

export function useReaderPreferences({
  identity,
  choirId,
  scoreId,
  pageCount,
  initialPage,
}: {
  identity: string;
  choirId: string;
  scoreId: string;
  pageCount?: number;
  initialPage?: number;
}) {
  const key = `reader-preferences:${identity}:${choirId}:${scoreId}`;
  const layoutKey = `reader-layout:${identity}`;
  const [state, setState] = useState<{ key: string; value: ReaderPreferences }>(
    () => {
      const saved = readPreferences(key, layoutKey);
      return { key, value: initialPage === undefined ? saved : { ...saved, page: initialPage } };
    },
  );
  const stored = state.key === key ? state.value : readPreferences(key, layoutKey);
  const preferences = useMemo(() => pageCount && stored.page > pageCount ? { ...stored, page: pageCount } : stored, [pageCount, stored]);
  if (state.key !== key || preferences !== stored) setState({ key, value: preferences });

  const update = useCallback(
    (change: (current: ReaderPreferences) => ReaderPreferences) => {
      setState((current) => ({
        key,
        value: change(current.key === key ? current.value : readPreferences(key, layoutKey)),
      }));
    },
    [key, layoutKey],
  );
  const setLayout = useCallback(
    (layout: ReaderLayout) => {
      try {
        localStorage.setItem(layoutKey, layout);
      } catch {
        // Keep the selection usable in memory.
      }
      update((current) => ({ ...current, layout }));
    },
    [layoutKey, update],
  );
  const setPage = useCallback(
    (value: number | ((page: number) => number)) =>
      update((current) => ({
        ...current,
        page: typeof value === "function" ? value(current.page) : value,
      })),
    [update],
  );

  useEffect(() => {
    try {
      // Older clients read both fields. Only seed the shared mode once.
      if (!readLayout(layoutKey)) localStorage.setItem(layoutKey, preferences.layout);
      localStorage.setItem(key, JSON.stringify(preferences));
    } catch {
      // Reader remains usable when browser storage is unavailable.
    }
  }, [key, layoutKey, preferences]);

  return {
    layout: preferences.layout,
    currentPage: preferences.page,
    setLayout,
    setCurrentPage: setPage,
  };
}

function readLayout(key: string): ReaderLayout | null {
  const layout = localStorage.getItem(key);
  return layout === "continuous" || layout === "page" ? layout : null;
}

function readPreferences(key: string, layoutKey: string): ReaderPreferences {
  const saved = readScorePreferences(key);
  try {
    return { ...saved, layout: readLayout(layoutKey) ?? saved.layout };
  } catch {
    return saved;
  }
}

function readScorePreferences(key: string): ReaderPreferences {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    if (!stored || typeof stored !== "object") return defaultPreferences;
    const candidate = stored as Partial<ReaderPreferences>;
    return {
      layout: candidate.layout === "continuous" ? "continuous" : "page",
      page:
        Number.isInteger(candidate.page) && Number(candidate.page) > 0
          ? Number(candidate.page)
          : 1,
    };
  } catch {
    return defaultPreferences;
  }
}
