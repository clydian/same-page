import type { ConnectionOrigins } from "../../src/shared/connection";
import type { Env } from "../env";

function httpsOrigin(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.origin === url.href.replace(/\/$/, "")) return url;
  } catch { /* Malformed configuration. */ }
  return undefined;
}

export function connectionEntries(env: Env): ConnectionOrigins | null {
  if (env.CONNECTIONS_ENABLED !== "true" || !env.CONNECTION_BACKUP_ORIGIN) return null;
  const primary = httpsOrigin(env.CONNECTION_PRIMARY_ORIGIN ?? env.BETTER_AUTH_URL);
  const backup = httpsOrigin(env.CONNECTION_BACKUP_ORIGIN);
  if (!primary || !backup || primary.origin === backup.origin) return null;
  // Credentials use SameSite=Lax. Limit authenticated entries to sibling hosts.
  const parentHost = (url: URL) => url.hostname.split(".").slice(1).join(".");
  if (parentHost(primary) !== parentHost(backup)) return null;
  const entries: ConnectionOrigins = { direct: primary.origin, backup: backup.origin };
  const backup2 = env.CONNECTION_BACKUP2_ORIGIN && httpsOrigin(env.CONNECTION_BACKUP2_ORIGIN);
  if (backup2 && parentHost(backup2) === parentHost(primary) &&
      backup2.origin !== primary.origin && backup2.origin !== backup.origin) entries.backup2 = backup2.origin;
  return entries;
}

export function connectionOrigins(env: Env): string[] | null {
  const entries = connectionEntries(env);
  return entries ? Object.values(entries) : null;
}
