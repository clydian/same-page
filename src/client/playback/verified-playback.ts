import type { ScoreAttachment } from '../../shared/attachments';
import { onDriveAccessRevoked, onDriveChange, onNavigationReset } from '../settings/navigation-events';
import type { PlaybackSource } from './playback-store';

type Row = Omit<PlaybackSource, 'attachment'>;
// One display snapshot shared by player and list audits. It can never supply
// bytes, attachment metadata or permission for a subsequent opening.
const verified = new Map<string, { drive: string; score: string; version: string }>();
const listeners = new Set<() => void>();
let revision = 0;
export const playbackRevision = () => revision;
export function subscribePlaybackAvailability(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function changed() {
  revision++;
  for (const listener of listeners) listener();
}
function rowKey({ ownerKey, sessionId, experience, choirId, score }: Row) {
  return JSON.stringify([ownerKey, sessionId, !!experience, choirId, score.id, score.currentVersion.id,
    score.currentVersion.sha256, score.updatedAt, score.attachmentCount]);
}
const versionKey = (item: ScoreAttachment) => JSON.stringify([item.id, item.revision, item.sizeBytes]);

export function rememberPlayback(row: Row, attachment?: ScoreAttachment) {
  const key = rowKey(row);
  const version = attachment && versionKey(attachment);
  if (verified.get(key)?.version === version) return;
  if (version) verified.set(key, { drive: row.choirId, score: row.score.id, version });
  else verified.delete(key);
  changed();
}

export function knownPlayback(row: Row, versions?: ScoreAttachment[]) {
  const saved = verified.get(rowKey(row));
  return !!saved && (!versions || versions.some(item => versionKey(item) === saved.version));
}

export function forgetPlayback(drive?: string, score?: string) {
  const size = verified.size;
  for (const [key, value] of verified) {
    if ((!drive || value.drive === drive) && (!score || value.score === score)) verified.delete(key);
  }
  if (size !== verified.size) changed();
}
onNavigationReset(() => forgetPlayback());
onDriveAccessRevoked(forgetPlayback);
onDriveChange(({ driveId, dropAuthority }) => { if (dropAuthority) forgetPlayback(driveId); });
