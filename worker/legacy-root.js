// Legacy Apple Home Screen icons can retain "/" after the App moves to "/app/".
// Leave the website, invitations and HTTP errors alone. Never cache a document.
self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.mode !== "navigate" || request.method !== "GET" || request.url !== self.location.origin + "/") return;
  event.respondWith(fetch(request).catch(() => Response.redirect(self.location.origin + "/app/", 307)));
});
