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
const wake = 'practice-result-pending';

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
  const key = keyFor(userId, record);
  try {
    if (!await deliver(userId, record, signal, retry)) return false;
  } catch (error) {
    if (signal.aborted) return false;
    // A transient authentication failure cannot prove the user lost access.
    if (stored && error instanceof SettingsRequestError) {
      if (error.status === 401) throw error;
      if (!error.code || !['forbidden', 'permission_denied', 'invalid_result', 'question_version_not_found', 'result_conflict'].includes(error.code)) return false;
      await localDatabase.system.delete(key).catch(() => undefined);
    }
    throw error;
  }
  if (stored) await localDatabase.system.delete(key).catch(() => undefined);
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
  try {
    const stored = await localDatabase.transaction('rw', localDatabase.system, async () => {
      if ((await readLogoutFence())?.userId === userId) return 'logout';
      await localDatabase.system.put({ key, value: JSON.stringify(record) });
      return 'stored';
    }).catch(() => 'unavailable');
    if (stored === 'logout') return 'failed';
    const persisted = stored === 'stored';
    if (online && navigator.onLine && !signal.aborted) {
      if (await send(userId, record, signal, false, persisted)) return 'saved';
      if (!persisted) return 'unconfirmed';
    }
    if (!persisted) return 'failed';
    window.dispatchEvent(new Event(wake));
    return 'pending';
  } finally {
    inFlight.delete(key);
  }
}

export function startResultRecovery(userId: string, signal: AbortSignal) {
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
        if (inFlight.has(key)) { pending = true; continue; }
        let raw: unknown;
        try { raw = JSON.parse(value); } catch { continue; }
        const parsed = recordSchema.safeParse(raw);
        if (!parsed.success || keyFor(userId, parsed.data) !== key) continue;
        if (!await localDatabase.system.get(key)) continue;
        try {
          if (!await send(userId, parsed.data, signal, true, true)) pending = true;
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
  signal.addEventListener('abort', () => { clearTimeout(timer); revoke(); }, { once: true });
  window.addEventListener('online', resume, { signal });
  window.addEventListener('pageshow', resume, { signal });
  document.addEventListener('visibilitychange', resume, { signal });
  window.addEventListener(wake, schedule, { signal });
  void run();
}
