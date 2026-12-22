// Only the old icon's exact navigation. /app/ has its own, more specific
// registration. Never cache documents or turn a server error into an App.
self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.mode !== "navigate" || request.method !== "GET") return;
  // Only reached when the more specific registration has retired on rollback.
  if (url.pathname.startsWith("/app/")) {
    event.waitUntil(self.registration.unregister());
    return;
  }
  if (url.pathname !== "/app") return;
  event.respondWith(fetch(request).then(response => {
    // A rollback serves the old App directly at /app again.
    if (response.ok) event.waitUntil(self.registration.unregister());
    return response;
  }, () => {
    url.pathname = "/app/";
    return Response.redirect(url, 307);
  }));
});
