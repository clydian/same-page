export const connectionRoutes = ["direct", "backup", "backup2"] as const;
export type ConnectionRoute = typeof connectionRoutes[number];
export type ConnectionOrigins = Record<"direct" | "backup", string> & { backup2?: string };
export function configuredRoutes(origins: ConnectionOrigins) {
  return connectionRoutes.filter(route => Boolean(origins[route]));
}
export function isConnectionRoute(value: string): value is ConnectionRoute {
  return connectionRoutes.some(route => route === value);
}
export type ConnectionMode = "auto" | ConnectionRoute;

// A path selects an entry, not an identity or trusted proxy header. ESA keeps
// the upstream Host/SNI canonical, so inferring the public host is unreliable.
export const connectionPrefix = "/api/_entry/";
export function connectionPath(route: ConnectionRoute, path: string) {
  return `${connectionPrefix}${route}${path.slice(4)}`;
}

// These flows establish/recover identity and must remain usable after expiry.
// Session inspection and sensitive mutations are deliberately separate.
export function establishesIdentity(path: string) {
  return path.startsWith("/api/auth/sign-in/") || path.startsWith("/api/auth/callback/") || [
    "/api/auth/flow", "/api/auth/registration/request-otp", "/api/auth/registration/complete",
    "/api/auth/email-otp/request-password-reset", "/api/auth/email-otp/check-verification-otp",
    "/api/auth/email-otp/reset-password", "/api/auth/request-password-reset", "/api/auth/reset-password",
  ].includes(path);
}

export const pricingMarketPath = "/api/pricing/market";

export function isPublicConnectionPath(path: string) {
  return establishesIdentity(path) || ["/api/auth/get-session", "/api/auth/social-providers", pricingMarketPath].includes(path)
    || /^\/api\/(?:connection\/|guest\/|health$|diagnostic-reports$|android-release)/.test(path);
}
