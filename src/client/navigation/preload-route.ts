import { createElement, lazy, useState, type ComponentType } from "react";

// Keep only route code between visits. A completed preload can render on the
// first pass, without suspending again on an already resolved import.
export function preloadRoute(load: () => Promise<{ default: ComponentType }>) {
  let pending: ReturnType<typeof load> | undefined;
  let ready: ComponentType | undefined;
  function preload() {
    return pending ??= load().then(module => {
      ready = module.default;
      return module;
    }, error => {
      pending = undefined;
      throw error;
    });
  }
  const LazyPage = lazy(preload);
  function Page() {
    // Keep the component type fixed for the lifetime of this visit.
    const [Route] = useState(() => ready ?? LazyPage);
    return createElement(Route);
  }
  return { Page, preload };
}
