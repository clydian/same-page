import { buildId } from '../../shared/build';

export function isAssetBootstrap(worker?: ServiceWorker | null) {
  return worker?.scriptURL?.startsWith(location.origin + '/app/sw.js?assets=') === true;
}

// Observe the browser directly: Workbox delays its waiting notification, so a
// fast manual handover can finish before its reload listener is attached.
export function watchControllerChanges(updated: () => void) {
  const workers = navigator.serviceWorker;
  if (!workers) return () => {};
  let previous = workers.controller;
  let disposed = false;
  const changed = () => {
    const next = workers.controller;
    const replaced = previous && next && previous !== next;
    const previousBootstrap = isAssetBootstrap(previous);
    previous = next;
    // Finishing a same-build first install does not replace the document.
    if (!replaced) return;
    if (!previousBootstrap) return updated();
    void requestWorker(next, { type: 'SAME_PAGE_SHELL_IDENTITY' }, 20_000).then(identity => {
      if (!disposed && next === workers.controller && identity && typeof identity === 'object' &&
          'buildId' in identity && identity.buildId !== buildId) updated();
    });
  };
  workers.addEventListener("controllerchange", changed);
  return () => { disposed = true; workers.removeEventListener("controllerchange", changed); };
}

// Public shell metadata only. Legacy workers may ignore the message; a missing
// reply must not hang page restoration or be treated as permission to reload.
export function requestWorker(worker: ServiceWorker, message: object, timeoutMs = 1500): Promise<unknown> {
  return new Promise(resolve => {
    let channel: MessageChannel;
    try { channel = new MessageChannel(); } catch { resolve(null); return; }
    const finish = (value: unknown) => { clearTimeout(timer); channel.port1.close(); resolve(value); };
    const timer = setTimeout(() => finish(null), timeoutMs);
    channel.port1.onmessage = event => finish(event.data);
    try { worker.postMessage(message, [channel.port2]); }
    catch { finish(null); }
  });
}
