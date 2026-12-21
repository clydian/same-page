export const appLaunchPath = "/app/";

export const navigationFallbackDenylist = [/^\/api(?:\/|$)/];

export function isApiPath(pathname: string) {
  try { return navigationFallbackDenylist.some(pattern => pattern.test(decodeURIComponent(pathname))); }
  catch { return true; } // Malformed URLs must reach the server, not the shell.
}

export const legacyAppPath = /^\/(?:admin|user|about|drives|choirs|tools|mine|install|appearance|login|diagnostics)(?:\/|$)/;
