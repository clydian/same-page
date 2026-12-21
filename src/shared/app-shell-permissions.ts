export function isPublicJoinPage({ pathname, search }: Pick<URL, "pathname" | "search">) {
  if (pathname !== "/" && pathname !== "/app/") return false;
  const join = new URLSearchParams(search).getAll("join");
  return join.length === 1 && join[0] === "1";
}

// Sight singing is reachable by client-side navigation from any app shell.
export const defaultAppShellPermissions = "camera=(), geolocation=(), microphone=(self)";
export function appShellPermissions(url: URL) {
  return isPublicJoinPage(url) ? "camera=(self), geolocation=(), microphone=(self)" : defaultAppShellPermissions;
}

export function withAppShellPermissions(response: Response, url: URL) {
  const policy = appShellPermissions(url);
  if (response.headers.get("Permissions-Policy") === policy) return response;
  const headers = new Headers(response.headers);
  headers.set("Permissions-Policy", policy);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}
