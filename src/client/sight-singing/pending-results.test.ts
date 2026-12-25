import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { localDatabase } from '../platform/local-database';
import { diagnosticFetch } from '../diagnostics/diagnostics';
import { pendingResults } from './pending-result-store';
import { startResultRecovery, submitPracticeResult } from './pending-results';

vi.mock('../diagnostics/diagnostics', () => ({ diagnosticFetch: vi.fn() }));

const request = vi.mocked(diagnosticFetch);
const result = { id: crypto.randomUUID(), version: 1, score: 80, voiceId: '0:0:0', voiceName: 'Soprano',
  speed: 1, delay: 0, metronome: true, backing: false } as const;
const question = crypto.randomUUID();
let controller: AbortController;

beforeEach(async () => {
  controller = new AbortController();
  await localDatabase.open();
  await localDatabase.system.clear();
  request.mockReset();
});

afterEach(() => controller.abort());

it('recovers only the signed-in owner and reuses the confirmed take after a missing receipt', async () => {
  const { signal } = controller;
  for (const owner of ['a', 'ab']) {
    expect(await submitPracticeResult(owner, 'drive', question, result, false, signal)).toBe('pending');
  }
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(Response.json({ error: 'result_receipt_not_found' }, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  startResultRecovery('a', signal);
  await vi.waitFor(async () => expect(await pendingResults('a').count()).toBe(0));
  expect(await pendingResults('ab').count()).toBe(1);
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[0][0]).toContain(result.id);
  expect(request.mock.calls[1][1]).toMatchObject({ method: 'POST', body: JSON.stringify(result) });
});

it('keeps a take through an ambiguous response and accepts its receipt without posting again', async () => {
  const { signal } = controller;
  request.mockRejectedValueOnce(new TypeError('network'))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  expect(await submitPracticeResult('a', 'drive', question, result, true, signal)).toBe('pending');
  expect(await pendingResults('a').count()).toBe(1);
  startResultRecovery('a', signal);
  await vi.waitFor(async () => expect(await pendingResults('a').count()).toBe(0));
  expect(request.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
});
