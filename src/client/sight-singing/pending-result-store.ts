import { localDatabase } from '../platform/local-database';

// A separate row per take prevents concurrent tabs overwriting one another.
export function resultPrefix(userId: string, choirId?: string) {
  return `practice-result:v1:${encodeURIComponent(userId)}:${choirId ? encodeURIComponent(choirId) + ':' : ''}`;
}

export function pendingResults(userId: string, choirId?: string) {
  return localDatabase.system.where('key').startsWith(resultPrefix(userId, choirId));
}
