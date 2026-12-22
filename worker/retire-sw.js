// Served at the obsolete script URL in either direction. No fetch handler,
// claims, cache deletion or client navigation. Closed windows need no votes.
self.addEventListener("activate", event => event.waitUntil(self.registration.unregister()));

async function windows(sender) {
  const clients = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return clients.filter(client => {
    const url = new URL(client.url);
    // The old App could initiate the update from its home page, too.
    return client.id === sender || url.pathname.startsWith("/app/") || url.pathname === "/app" ||
      legacyAppPath.test(url.pathname) || (url.pathname === "/" && url.searchParams.has("join"));
  });
}

function approve(client, automatic) {
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const finish = accepted => { clearTimeout(timer); channel.port1.close(); resolve(accepted); };
    const timer = setTimeout(() => finish(false), 1500);
    channel.port1.onmessage = reply => finish(reply.data === true);
    client.postMessage({ type: "SAME_PAGE_UPDATE_PROBE", requested: true, automatic }, [channel.port2]);
  });
}

async function retire(event) {
  // A channel switch can make a waiting retirement obsolete.
  const response = await fetch(self.location.href, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000) });
  if (!response.ok) return { safe: false, reason: "incomplete" };
  if (!response.headers.has("X-Same-Page-Retire")) return { safe: false, reason: "stale" };

  const sender = event.source?.id;
  const clients = await windows(sender);
  if (!clients.some(client => client.id === sender)) return { safe: false };
  // Same two votes as an ordinary update, without a force-update override.
  for (let round = 0; round < 2; round++) {
    const votes = await Promise.all(clients.map(client => approve(client, event.data.automatic === true)));
    if (!votes.every(Boolean) || (await windows(sender)).some(client => !clients.some(old => old.id === client.id))) {
      return { safe: false };
    }
  }
  await self.skipWaiting();
  return { safe: true };
}

self.addEventListener("message", event => {
  if (event.data?.type !== "SAME_PAGE_SAFE_UPDATE" || event.data.requested !== true || !event.ports[0]) return;
  event.waitUntil(retire(event).catch(() => ({ safe: false, reason: "incomplete" }))
    .then(reply => event.ports[0].postMessage(reply)));
});
