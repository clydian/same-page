import { type ConnectionRoute } from './connection';

export function readRoutes(preferred: ConnectionRoute, fallback: boolean): ConnectionRoute[] {
  return fallback ? [preferred, preferred === 'direct' ? 'backup' : 'direct'] : [preferred];
}
// A bounded recovery hint, not proof that the shared backend is healthy.
export function gatewayFailure(status: number) { return status === 502 || status === 504; }
class GatewayReadError extends Error { constructor() { super('public_asset_unavailable'); } }

export function networkFailure(error: unknown) {
  return error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError';
}
// The caller owns the total task budget. Each attempt owns its shorter deadline
// and removes its timer/listener on success, cancellation or failure.
export async function readAttempt<T>(operation: (signal: AbortSignal) => Promise<T>, caller: AbortSignal | undefined, timeoutMs: number): Promise<T> {
  caller?.throwIfAborted();
  const controller = new AbortController();
  const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;
  const timer = setTimeout(() => controller.abort(new DOMException('Read timeout', 'TimeoutError')), timeoutMs);
  let aborted: (() => void) | undefined;
  try {
    return await Promise.race([
      operation(signal),
      new Promise<never>((_resolve, reject) => {
        aborted = () => reject(signal.reason);
        signal.addEventListener('abort', aborted, { once: true });
        if (signal.aborted) aborted();
      }),
    ]);
  } catch (error) {
    controller.abort(error);
    throw error;
  } finally {
    clearTimeout(timer);
    if (aborted) signal.removeEventListener('abort', aborted);
  }
}

// These deadlines apply to a complete attempt; connection setup is a shorter cap.
const manifestBudgetMs = 15_000, manifestFirstAttemptMs = 6_000, bodyIdleMs = 10_000;
export type PublicReadPolicy = 'asset' | 'manifest';

function retryableReadFailure(error: unknown) {
  return networkFailure(error) || error instanceof GatewayReadError;
}

const backupDelayMs = 1_000;
type ReadAttempt<T> = (signal: AbortSignal, stopBackupTimer: () => void) => Promise<T>;

export async function readWithBackup<T>(
  preferred: ReadAttempt<T>,
  backup: ReadAttempt<T>,
  signal: AbortSignal,
  retryable: (result: PromiseSettledResult<T>, fromBackup: boolean) => boolean,
): Promise<T> {
  const controllers = [new AbortController(), new AbortController()];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stopBackupTimer = () => { if (timer !== undefined) clearTimeout(timer); };
  const track = async (read: ReadAttempt<T>, index: number) => {
    const attemptSignal = AbortSignal.any([signal, controllers[index].signal]);
    let result: PromiseSettledResult<T>;
    try { result = { status: 'fulfilled', value: await read(attemptSignal, stopBackupTimer) }; }
    catch (reason) { result = { status: 'rejected', reason }; }
    return { index, result };
  };
  let winner: number | undefined;
  try {
    signal.throwIfAborted();
    const delay = new Promise<undefined>(resolve => { timer = setTimeout(resolve, backupDelayMs, undefined); });
    const first = track(preferred, 0);
    let settled = await Promise.race([first, delay]);
    signal.throwIfAborted();
    if (settled === undefined) {
      const second = track(backup, 1);
      settled = await Promise.race([first, second]);
      if (retryable(settled.result, settled.index === 1)) {
        const other = await (settled.index === 0 ? second : first);
        // If backup completed first but neither attempt worked, return the
        // backup outcome just as when recovery starts after a primary failure.
        if (settled.index === 0 || !retryable(other.result, false)) settled = other;
      }
    } else if (retryable(settled.result, false)) {
      settled = await track(backup, 1);
    }
    signal.throwIfAborted();
    if (settled.result.status === 'rejected') throw settled.result.reason;
    winner = settled.index;
    return settled.result.value;
  } finally {
    stopBackupTimer();
    controllers.forEach((controller, index) => { if (index !== winner) controller.abort(); });
  }
}

// Read the body with a progress deadline, releasing the old stream on every exit.
// A failed attempt is discarded; bytes from different routes are never joined.
export async function readBodyChunks(response: Response, signal: AbortSignal, idleMs: number, receive: (chunk: Uint8Array) => void) {
  const reader = response.body?.getReader();
  if (!reader) return;
  let idleDeadline = Date.now() + idleMs, complete = false;
  try {
    signal.throwIfAborted();
    while (true) {
      const remaining = idleDeadline - Date.now();
      if (remaining <= 0) throw new DOMException('Read stalled', 'TimeoutError');
      const { done, value } = await readAttempt(() => reader.read(), signal, remaining);
      if (done) { complete = true; break; }
      if (value.byteLength) {
        receive(value);
        idleDeadline = Date.now() + idleMs;
      }
    }
  } finally {
    // Cancellation can itself stall. Do not extend the read budget while waiting
    // for it, or let its rejection become an unhandled promise.
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readBody(response: Response, signal: AbortSignal, idleMs = bodyIdleMs, onProgress?: (receivedBytes: number) => void) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  onProgress?.(0);
  await readBodyChunks(response, signal, idleMs, chunk => { chunks.push(chunk); size += chunk.byteLength; onProgress?.(size); });
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

export interface PublicAssetOptions {
  origin: string;
  origins?: Record<ConnectionRoute, string>;
  send?: typeof fetch;
  timeoutMs?: number;
  routes?: () => ConnectionRoute[];
}
// Only sealed release paths may cross origins. This interface reads the whole
// response and verifies it before returning; a broken body can therefore fail
// over just like a connection failure. No cookies or business requests cross it.
export function publicAssetReader(options: PublicAssetOptions) {
  const send: typeof fetch = (...args) => (options.send ?? globalThis.fetch)(...args);
  let preferred: ConnectionRoute = options.origin === options.origins?.backup ? 'backup' : 'direct';
  let succeeded = false;
  return async (path: string, verify: (response: Response) => Promise<boolean>, signal?: AbortSignal, policy: PublicReadPolicy = 'asset', onProgress?: (receivedBytes: number) => void): Promise<Response> => {
    const url = new URL(path, options.origin);
    if (url.origin !== options.origin) throw new Error('invalid_public_asset_origin');
    const fixed = /^\/_releases\/[a-f0-9]{40}\/(?!\/)[^?#]+$/.test(url.pathname);
    const allowed = fixed && options.origins ? options.routes?.() ?? readRoutes(preferred, true) : [preferred];
    const routes = succeeded && allowed.includes(preferred) ? [preferred, ...allowed.filter(route => route !== preferred)] : allowed;
    const attemptLimit = options.timeoutMs ?? 60_000;
    const totalMs = policy === 'manifest' ? manifestBudgetMs : attemptLimit * routes.length;
    const deadline = Date.now() + totalMs;
    const readRoute = async (route: ConnectionRoute, total: AbortSignal, limit: number, progress?: (bytes: number) => void) => {
      total.throwIfAborted();
      const endpoint = new URL(url);
      if (fixed && options.origins) endpoint.host = new URL(options.origins[route]).host;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new DOMException('Read deadline', 'TimeoutError');
      const attemptMs = Math.min(remaining, limit);
      return readAttempt(async attempt => {
        const response = await readAttempt(connect => {
          const init = { method: 'GET', credentials: 'omit', mode: 'cors', cache: 'no-store', redirect: 'error', signal: connect } as const;
          return send(new Request(endpoint, init));
        }, attempt, Math.min(4000, attemptMs));
        if (response.status !== 200) {
          void response.body?.cancel().catch(() => {});
          if (fixed && gatewayFailure(response.status)) throw new GatewayReadError();
          throw new Error('public_asset_unavailable');
        }
        // Validation errors remain content errors, including validator TypeErrors.
        const bytes = await readBody(response, attempt, policy === 'manifest' ? attemptMs : bodyIdleMs, progress);
        attempt.throwIfAborted();
        const headers = new Headers(response.headers);
        headers.delete('content-encoding'); headers.delete('content-length'); headers.delete('vary');
        try {
          if (!await verify(new Response(bytes, { status: 200, headers }))) throw new Error('invalid_asset');
        } catch (cause) { throw new Error('public_asset_integrity', { cause }); }
        attempt.throwIfAborted();
        return { route, response: new Response(bytes, { status: 200, headers }) };
      }, total, attemptMs);
    };
    const winner = await readAttempt(async total => {
      const [primary, backup] = routes;
      if (policy === 'manifest' && primary && backup) {
        // Never mix byte progress from the two attempts. The caller counts the
        // manifest once, after its verified response is ready.
        return readWithBackup(
          attempt => readRoute(primary, attempt, manifestFirstAttemptMs),
          attempt => readRoute(backup, attempt, manifestBudgetMs),
          total,
          result => result.status === 'rejected' && retryableReadFailure(result.reason),
        );
      }
      for (const [index, route] of routes.entries()) {
        try {
          return await readRoute(route, total, policy === 'manifest' ? manifestBudgetMs : attemptLimit, onProgress);
        } catch (error) {
          total.throwIfAborted();
          if (!retryableReadFailure(error) || index + 1 === routes.length) throw error;
        }
      }
      throw new Error('public_asset_unavailable');
    }, signal, totalMs);
    signal?.throwIfAborted();
    preferred = winner.route;
    succeeded = true;
    return winner.response;
  };
}
