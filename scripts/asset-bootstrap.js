// Embedded by shellManifest before hashing the release HTML. A module whose
// fetch has failed can stay failed for this document, so defer discovery too.
{
  const template = document.currentScript.previousElementSibling;
  const build = document.querySelector('meta[name="same-page-build-id"]').content;
  async function prepare() {
    const workers = navigator.serviceWorker;
    if (!workers || !template.dataset.origins.split(' ').includes(location.origin)) return;
    workers.addEventListener('message', event => {
      if (event.data?.type !== 'SAME_PAGE_ASSET_ROUTE') return;
      let mode;
      try { mode = JSON.parse(localStorage.getItem('same-page.connection-mode.v2')); } catch { /* automatic */ }
      event.ports[0]?.postMessage(mode?.expiresAt > Date.now() ? mode.route : null);
    });
    if (workers.controller) return;
    const registration = await workers.getRegistration('/app/');
    const script = '/app/sw.js?assets=' + build;
    if (!registration || registration.scope === location.origin + "/") {
      await workers.register(script, { scope: '/app/', updateViaCache: 'none' });
    } else if (registration.active || registration.installing?.scriptURL !== location.origin + script) {
      return;
    }
    // A second tab can see the first tab's installer before it claims either window.
    if (!workers.controller) await new Promise(resolve => workers.addEventListener('controllerchange', resolve, { once: true }));
  }
  // Registration can be forbidden or stalled. Always retain native loading.
  Promise.race([prepare().catch(() => {}), new Promise(resolve => setTimeout(resolve, 4000))]).then(() => {
    const fragment = document.importNode(template.content, true);
    document.head.append(fragment);
  });
}
