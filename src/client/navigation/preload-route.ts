import { lazy, type ComponentType } from "react";

// Keep only route code between visits. A completed preload can render on the
// first pass, without suspending again on an already resolved import.
export function preloadRoute<Props extends object = object>(load: () => Promise<{ default: ComponentType<Props> }>) {
  let pending: ReturnType<typeof load> | undefined;
  let ready: ComponentType<Props> | undefined;
  function preload() {
    return pending ??= load().then(module => {
      ready = module.default;
      return module;
    }, error => {
      pending = undefined;
      throw error;
    });
  }
  return { createPage: () => ready ?? lazy(preload), preload };
}
