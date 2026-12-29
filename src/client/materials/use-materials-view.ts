import { useLayoutEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { useVisitStorage } from "../navigation/navigation-context";

type View = { search: string; top: number };

export function useMaterialsView(owner: string, choirId: string, folderId: string | undefined, ready: boolean) {
  const location = useLocation();
  const folder = `materials:${owner}:${choirId}:${folderId ?? ""}`;
  const { store, key } = useVisitStorage(folder);
  // Browser Back revisits an entry. Breadcrumbs push a new entry for an ancestor.
  function readView() {
    const saved = (store?.get(key) ?? (location.state?.materialBreadcrumb ? store?.get(folder) : undefined)) as View | undefined;
    return { key, search: saved?.search ?? "", top: saved?.top ?? 0 };
  }
  const [view, setView] = useState(readView);
  if (view.key !== key) setView(readView());

  useLayoutEffect(() => {
    if (!ready) return;
    if (!store?.has(key)) store?.set(key, { search: view.search, top: view.top });
    document.documentElement.scrollTop = view.top;
  }, [ready, store, key, view.search, view.top]);

  function setSearch(search: string) {
    store?.set(key, { search, top: 0 });
    setView({ key, search, top: 0 });
  }
  function remember(top = window.scrollY) {
    const saved = { search: view.search, top };
    store?.set(key, saved);
    store?.set(folder, saved);
  }
  return { search: view.search, setSearch, remember };
}
