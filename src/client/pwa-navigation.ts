export const appLaunchPath = "/app/";

// Keep one canonical cache key and one physical release object per worker.
export function workerAssetPath(path: string) {
  return /^\/app\/(?:_releases\/[a-f0-9]{40}\/)?assets\/(?:[\w.-]+\.worker|alphaTab\.core)-[\w-]+\.m?js$/.test(path)
    ? path.slice(4) : undefined;
}

export const navigationFallbackDenylist = [/^\/api(?:\/|$)/];

export function isApiPath(pathname: string) {
  try { return navigationFallbackDenylist.some(pattern => pattern.test(decodeURIComponent(pathname))); }
  catch { return true; } // Malformed URLs must reach the server, not the shell.
}

export const legacyAppPath = /^\/(?:admin|user|about|drives|choirs|tools|mine|install|appearance|login|diagnostics)(?:\/|$)/;
