import { z } from 'zod';
import { rhythmResultSubmissionSchema } from '../../shared/rhythm-results';
import { sightSingingResultSubmissionSchema } from '../../shared/sight-singing-results';
import { readLogoutFence } from '../auth/logout-fence';
import { localDatabase } from '../platform/local-database';
import { onDriveAccessRevoked } from '../settings/navigation-events';
import { SettingsRequestError } from '../settings/settings-request';
import { pendingResults, resultPrefix } from './pending-result-store';
import { practiceReceipt, revalidatePracticeResults, savePracticeResult, type PracticeResultSaveStatus } from './result-publication';

const recordSchema = z.object({
  choirId: z.string().min(1), questionId: z.uuid(),
  result: z.union([rhythmResultSubmissionSchema, sightSingingResultSubmissionSchema]),
}).strict();
type Pending = z.infer<typeof recordSchema>;
const inFlight = new Set<string>();
const keyFor = (userId: string, record: Pending) => resultPrefix(userId, record.choirId) + record.result.id;

// Dexie counts and removes the exact row in one write transaction.
export function removePendingResult(userId: string, choirId: string, id: string) {
  return localDatabase.system.where('key').equals(resultPrefix(userId, choirId) + id).delete().catch(() => 0);
}
export const pendingResultEvent = 'practice-result-pending';

async function deliver(userId: string, record: Pending, signal: AbortSignal, retry: boolean) {
  const { choirId, questionId, result } = record;
  const args = [choirId, questionId, userId, result, signal] as const;
  if (retry) {
    const receipt = await practiceReceipt(...args);
    if (receipt !== 'missing') return receipt === 'saved';
    if (!await localDatabase.system.get(keyFor(userId, record)) || (await readLogoutFence())?.userId === userId) return false;
  }
  return savePracticeResult(...args);
}

async function send(userId: string, record: Pending, signal: AbortSignal, retry: boolean, stored: boolean) {
  const remove = () => removePendingResult(userId, record.choirId, record.result.id);
  try {
    if (!await deliver(userId, record, signal, retry)) return false;
  } catch (error) {
    if (signal.aborted) return false;
    // A transient authentication failure cannot prove the user lost access.
    if (stored && error instanceof SettingsRequestError) {
      if (error.status === 401) throw error;
      if (!error.code || !['forbidden', 'permission_denied', 'invalid_result', 'question_version_not_found', 'result_conflict'].includes(error.code)) return false;
      const removed = await remove();
      if (retry && !removed) return false;
    }
    throw error;
  }
  // A withdrawal or another tab may have consumed this take while the receipt was in flight.
  const removed = stored && await remove();
  if (retry && !removed) return false;
  if (!signal.aborted) revalidatePracticeResults({ owner: `user:${userId}`, choirId: record.choirId },
    record.questionId, 'delay' in record.result ? 'rhythm' : 'sight-singing');
  return true;
}

export async function submitPracticeResult(userId: string, choirId: string, questionId: string,
  result: Pending['result'], online: boolean, signal: AbortSignal): Promise<PracticeResultSaveStatus> {
  // Validate the exact wire payload before persistence. Never store a take,
  // recording, trace, or tap list in the recovery queue.
  const record = recordSchema.parse({ choirId, questionId, result });
  const key = keyFor(userId, record);
  inFlight.add(key);
  let pending = false;
  try {
    const stored = await localDatabase.transaction('rw', localDatabase.system, async () => {
      if ((await readLogoutFence())?.userId === userId) return 'logout';
      await localDatabase.system.put({ key, value: JSON.stringify(record) });
      return 'stored';
    }).catch(() => 'unavailable');
    if (stored === 'logout') return 'failed';
    const persisted = stored === 'stored';
    pending = persisted;
    if (online && navigator.onLine && !signal.aborted) {
      if (await send(userId, record, signal, false, persisted)) { pending = false; return 'saved'; }
      if (!persisted) return 'unconfirmed';
    }
    if (!persisted) return 'failed';
    return 'pending';
  } finally {
    inFlight.delete(key);
    if (pending) window.dispatchEvent(new Event(pendingResultEvent));
  }
}

function parsePending(userId: string, { key, value }: { key: string; value: string }) {
  let raw: unknown;
  try { raw = JSON.parse(value); } catch { return; }
  const parsed = recordSchema.safeParse(raw);
  if (parsed.success && keyFor(userId, parsed.data) === key) return parsed.data;
}

export async function pendingForQuestion(userId: string, choirId: string, questionId: string, rhythm: boolean) {
  const rows = await pendingResults(userId, choirId).toArray();
  return rows.flatMap(row => {
    if (inFlight.has(row.key)) return [];
    const item = parsePending(userId, row);
    return item?.questionId === questionId && ('delay' in item.result) === rhythm ? [item] : [];
  });
}

// Automatic and manual retries share one request and the authenticated session's lifetime.
const sessions = new Map<string, (item: Pending) => Promise<boolean>>();
export async function retryPracticeResult(userId: string, item: Pending) {
  return await sessions.get(userId)?.(item) ?? false;
}

export function startResultRecovery(userId: string, signal: AbortSignal, notify?: (saved: boolean) => void) {
  const retries = new Map<string, Promise<boolean>>();
  async function recover(item: Pending, key: string) {
    if (!active() || inFlight.has(key) || !await localDatabase.system.get(key)
      || (await readLogoutFence())?.userId === userId) return false;
    try {
      const saved = await send(userId, item, signal, true, true);
      if (saved && !signal.aborted) notify?.(true);
      return saved;
    } catch (error) {
      if (!signal.aborted && !await localDatabase.system.get(key)) notify?.(false);
      throw error;
    }
  }
  function retry(item: Pending) {
    const key = keyFor(userId, item);
    const current = retries.get(key);
    if (current) return current;
    const request = recover(item, key).finally(() => retries.delete(key));
    retries.set(key, request);
    return request;
  }
  sessions.set(userId, retry);
  let running = false, requested = false, delay = 5000;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const active = () => !signal.aborted && navigator.onLine && document.visibilityState !== 'hidden';
  const schedule = () => {
    if (!active() || timer) return;
    if (running) { requested = true; return; }
    timer = setTimeout(run, delay);
    delay = Math.min(delay * 2, 300_000);
  };
  async function run() {
    clearTimeout(timer);
    timer = undefined;
    if (!active()) return;
    if (running) { requested = true; return; }
    running = true;
    let pending = false;
    try {
      const rows = await pendingResults(userId).toArray();
      for (const { key, value } of rows) {
        if (!active() || (await readLogoutFence())?.userId === userId) return;
        const item = parsePending(userId, { key, value });
        if (!item) continue;
        try {
          if (!await retry(item)) pending = true;
        } catch (error) {
          if (error instanceof SettingsRequestError && error.status === 401) break;
          pending = true;
        }
      }
    } catch {
      pending = true;
    } finally {
      running = false;
      if (requested) { requested = false; void run(); }
      else if (pending) schedule();
      else delay = 5000;
    }
  }
  const resume = () => { delay = 5000; void run(); };
  const revoke = onDriveAccessRevoked(id => { void pendingResults(userId, id).delete().catch(() => undefined); });
  signal.addEventListener('abort', () => {
    if (sessions.get(userId) === retry) sessions.delete(userId);
    clearTimeout(timer); revoke();
  }, { once: true });
  window.addEventListener('online', resume, { signal });
  window.addEventListener('pageshow', resume, { signal });
  document.addEventListener('visibilitychange', resume, { signal });
  window.addEventListener(pendingResultEvent, schedule, { signal });
  void run();
}
