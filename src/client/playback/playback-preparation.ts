import type { PreparedMusicXmlDocument as PreparedMusicXml } from '@same-page/player/musicxml-direction-timing';
import { isCompatibleMusicXmlPreparation } from '@same-page/player/preparation-format';
import { onNavigationReset, onDriveChange } from '../settings/navigation-events';
import type { PlaybackSource } from './playback-store';
const MAX_BYTES = 32 * 1024 * 1024, MAX_ITEMS = 4, TTL = 5 * 60_000;
type Preparation = { bytes: Uint8Array; prepared?: PreparedMusicXml };
type Entry = {
  choirId: string;
  leases: Set<object>;
  cached?: { value: Preparation; cacheIdentity: string; sizeBytes: number };
  idleUntil?: number;
};
const entries = new Map<string, Entry>();
let expiryTimer: ReturnType<typeof setTimeout> | undefined;
const keyFor = (source: PlaybackSource) => JSON.stringify([source.ownerKey, source.sessionId, source.choirId, source.score.id, source.attachment.id, source.attachment.revision]);

function maintainIdleCache() {
  clearTimeout(expiryTimer);
  const now = Date.now();
  let count = 0, total = 0, nextExpiry = Infinity;
  // Keep the newest unexpired prefix that fits both idle budgets.
  for (const [key, { cached, idleUntil }] of [...entries].reverse()) {
    if (!cached || idleUntil === undefined) continue;
    if (idleUntil > now) {
      count++;
      total += cached.sizeBytes;
      if (count <= MAX_ITEMS && total <= MAX_BYTES) {
        nextExpiry = Math.min(nextExpiry, idleUntil);
        continue;
      }
    }
    entries.delete(key);
  }
  expiryTimer = nextExpiry === Infinity ? undefined : setTimeout(maintainIdleCache, Math.max(1, nextExpiry - now));
}

function markRecentlyUsed(key: string, entry: Entry) {
  entries.delete(key);
  entries.set(key, entry);
}

export function clearPlaybackPreparation(source: PlaybackSource) {
  entries.delete(keyFor(source));
  maintainIdleCache();
}
/** A lease keeps only immutable input alive; every opening still creates a new player. */
export function acquirePlaybackPreparation(source: PlaybackSource) {
  const key = keyFor(source), token = {};
  const previous = entries.get(key);
  const expired = previous?.idleUntil !== undefined && previous.idleUntil <= Date.now();
  const entry: Entry = previous && !expired ? previous : { leases: new Set<object>(), choirId: source.choirId };
  entry.leases.add(token);
  entry.idleUntil = undefined;
  entries.set(key, entry);
  maintainIdleCache();
  const current = () => {
    const entry = entries.get(key);
    return entry?.leases.has(token) ? entry : undefined;
  };
  return {
    read(cacheIdentity: string) {
      const entry = current();
      if (!entry?.cached) return;
      if (entry.cached.cacheIdentity !== cacheIdentity) {
        entry.cached = undefined;
        return;
      }
      markRecentlyUsed(key, entry);
      return entry.cached.value;
    },
    save(cacheIdentity: string, bytes: Uint8Array, prepared?: PreparedMusicXml) {
      const entry = current();
      if (!entry || prepared && !isCompatibleMusicXmlPreparation(prepared)) return;
      const scores = prepared && 'kind' in prepared ? prepared.scores : [];
      const metadata = prepared ? { ...prepared, bytes: undefined, ...(scores.length ? { scores: scores.map(score => ({ ...score, bytes: undefined })) } : {}) } : undefined;
      const metadataBytes = metadata ? new TextEncoder().encode(JSON.stringify(metadata)).byteLength + scores.reduce((sum, score) => sum + score.bytes.byteLength, 0) : 0;
      // Count serialized bytes, including separately prepared Opus scores.
      const sizeBytes = bytes.byteLength + (prepared?.bytes.byteLength ?? 0) + metadataBytes;
      if (!entry.cached) markRecentlyUsed(key, entry);
      entry.cached = { value: { bytes, prepared }, cacheIdentity, sizeBytes };
    },
    release() {
      const entry = current();
      if (!entry) return;
      entry.leases.delete(token);
      if (!entry.leases.size) {
        if (entry.cached) entry.idleUntil = Date.now() + TTL;
        else entries.delete(key);
      }
      maintainIdleCache();
    },
  };
}
export function clearPlaybackPreparations() {
  entries.clear();
  maintainIdleCache();
}
onNavigationReset(clearPlaybackPreparations);
onDriveChange(impact => {
  if (!impact.dropAuthority) return;
  for (const [key, entry] of entries) if (entry.choirId === impact.driveId) entries.delete(key);
  maintainIdleCache();
});
