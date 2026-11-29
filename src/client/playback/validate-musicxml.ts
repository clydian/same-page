import type { MusicXmlErrorCode } from '@same-page/player/format';
import { getMessages, sourceLocale, type AppLocale } from '../../i18n';
import { untilAborted } from '../platform/abortable';

export class InvalidMusicXmlFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidMusicXmlFileError';
  }
}

export async function validateMusicXmlFile(file: File, signal: AbortSignal, locale: AppLocale = sourceLocale) {
  signal.throwIfAborted();
  const t = getMessages(locale, 'practice');
  const deadline = new AbortController();
  const checking = AbortSignal.any([signal, deadline.signal]);
  const timeout = setTimeout(() => deadline.abort(new Error(t('validationTimeout'))), 30_000);
  let worker: Worker | undefined;
  try {
    const bytes = await untilAborted(file.arrayBuffer(), checking);
    checking.throwIfAborted();
    await untilAborted(new Promise<void>((resolve, reject) => {
      worker = new Worker(new URL('./musicxml-validation.worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = reject;
      worker.onmessageerror = reject;
      worker.onmessage = (event: MessageEvent<{ ok?: boolean; code?: MusicXmlErrorCode }>) => {
        if (event.data?.ok === true) { resolve(); return; }
        const code = event.data?.code;
        reject(code ? new InvalidMusicXmlFileError(t(code)) : new Error('musicxml_validation_failed'));
      };
      worker.postMessage(new Uint8Array(bytes), [bytes]);
    }), checking);
  } catch (error) {
    if (checking.aborted || error instanceof InvalidMusicXmlFileError) throw error;
    throw new Error(t(navigator.onLine ? 'validationFailure' : 'validationOffline'), { cause: error });
  } finally {
    clearTimeout(timeout);
    worker?.terminate();
  }
}
