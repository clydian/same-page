import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MusicXmlErrorCode } from '@same-page/player/format';
import { InvalidMusicXmlFileError, validateMusicXmlFile } from './validate-musicxml';

class ValidationWorker {
  static instances: ValidationWorker[] = [];
  onmessage?: (event: { data: { ok?: boolean; code?: MusicXmlErrorCode } }) => void;
  onerror?: () => void;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() { ValidationWorker.instances.push(this); }
}
const bytes = new ArrayBuffer(4);
function pendingFile() {
  let complete!: (bytes: ArrayBuffer) => void;
  const arrayBuffer = vi.fn(() => new Promise<ArrayBuffer>(resolve => { complete = resolve; }));
  return { file: { arrayBuffer } as unknown as File, complete: () => complete(bytes) };
}
function readyFile() { return { arrayBuffer: async () => bytes } as File; }
beforeEach(() => { vi.useFakeTimers(); ValidationWorker.instances = []; vi.stubGlobal('Worker', ValidationWorker); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('times out stalled file reading and ignores a late read', async () => {
  const { file, complete } = pendingFile();
  const checking = validateMusicXmlFile(file, new AbortController().signal);
  const rejected = expect(checking).rejects.toThrow('乐谱检查超时');
  await vi.advanceTimersByTimeAsync(30_000);
  await rejected;
  complete(); await vi.advanceTimersByTimeAsync(0);
  expect(ValidationWorker.instances).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});

it('uses one deadline for file reading and Worker validation', async () => {
  const { file, complete } = pendingFile();
  const checking = validateMusicXmlFile(file, new AbortController().signal);
  const rejected = expect(checking).rejects.toThrow('乐谱检查超时');
  await vi.advanceTimersByTimeAsync(29_000);
  complete(); await vi.advanceTimersByTimeAsync(0);
  const worker = ValidationWorker.instances[0]!;
  expect(worker.postMessage).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1_000);
  await rejected;
  expect(worker.terminate).toHaveBeenCalledOnce();
  worker.onmessage?.({ data: { ok: true } });
  expect(vi.getTimerCount()).toBe(0);
});

it.each(['read', 'worker'])('cancels during %s without accepting late completion', async stage => {
  const controller = new AbortController();
  const { file, complete } = pendingFile();
  const checking = validateMusicXmlFile(file, controller.signal);
  const rejected = expect(checking).rejects.toMatchObject({ name: 'AbortError' });
  if (stage === 'worker') { complete(); await vi.advanceTimersByTimeAsync(0); }
  controller.abort();
  await rejected;
  complete(); await vi.advanceTimersByTimeAsync(0);
  if (stage === 'read') expect(ValidationWorker.instances).toHaveLength(0);
  else {
    const worker = ValidationWorker.instances[0]!;
    expect(worker.terminate).toHaveBeenCalledOnce();
    worker.onmessage?.({ data: { ok: true } });
  }
  expect(vi.getTimerCount()).toBe(0);
});

it.each([true, false])('keeps the Worker validation result (ok=%s)', async ok => {
  const checking = validateMusicXmlFile(readyFile(), new AbortController().signal);
  const result = ok ? expect(checking).resolves.toBeUndefined() : expect(checking).rejects.toMatchObject({
    name: InvalidMusicXmlFileError.name, message: 'XML 结构无效，请从制谱软件重新导出。',
  });
  await vi.advanceTimersByTimeAsync(0);
  const worker = ValidationWorker.instances[0]!;
  worker.onmessage?.({ data: ok ? { ok: true } : { ok: false, code: 'validationXmlStructure' } });
  await result;
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});


it.each([
  [true, '无法检查乐谱，请重试。'],
  [false, '当前无法检查乐谱，请联网后重试。'],
])('reports Worker startup failures without rejecting the file as invalid (online=%s)', async (online, message) => {
  vi.stubGlobal('navigator', { onLine: online });
  const checking = validateMusicXmlFile(readyFile(), new AbortController().signal);
  const result = expect(checking).rejects.toMatchObject({ name: 'Error', message });
  await vi.advanceTimersByTimeAsync(0);
  const worker = ValidationWorker.instances[0]!;
  worker.onerror?.();
  await result;
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('reports a local file read failure without marking the contents invalid', async () => {
  vi.stubGlobal('navigator', { onLine: true });
  const file = { arrayBuffer: () => Promise.reject(new DOMException('unavailable', 'NotReadableError')) } as File;
  await expect(validateMusicXmlFile(file, new AbortController().signal)).rejects.toMatchObject({
    name: 'Error', message: '无法检查乐谱，请重试。',
  });
  expect(ValidationWorker.instances).toHaveLength(0);
});
