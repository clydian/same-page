import { prepareMusicXmlForPlaybackBytes } from '@same-page/player/engine';
import { MusicXmlError } from '@same-page/player/format';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import type { AppLocale } from '../../i18n';
import { SIGHT_SINGING_SCORE_MAX_BYTES } from '../../shared/sight-singing';
import { diagnosticRead } from '../diagnostics/diagnostics';
import { readBody } from '../../shared/read-transport';
import { driveReadError, isSettingsReadDenied } from '../settings/settings-request';
import { captureNavigationIdentity, onDriveChange } from '../settings/navigation-events';
import { acquirePlaybackPreparation, clearPlaybackPreparation } from '../playback/playback-preparation';
import { MUSICXML_READ_TIMEOUT_MS, readPlaybackAttachment, resolveMusicXmlSource, validateMusicXmlAttachment } from '../playback/musicxml-source';
import { readOfflineMusicXml, revokeOfflineMusicXml } from '../playback/offline-musicxml';
import { PracticeOpeningError } from '../playback/practice-error';
import type { PlaybackSource } from '../playback/playback-store';
import { InvalidMusicXmlFileError, validateMusicXmlFile } from '../playback/validate-musicxml';
import { loadMelodyScore, type MelodyScore } from './melody';
import { prepareOfflinePlayerAssets, offlinePlayerAssetsReady } from '../playback/offline-player-assets';
import type { PublishedQuestion } from '../../shared/sight-singing';
import { capturePublishedQuestionCopy, type PublishedQuestionScope } from './published-question-cache';
import { isSightSingingMemberDenied, publicPath, publishedPath } from './read';
import { exerciseXml, publicExercises } from './public-exercises';

export type MelodySource =
  | { kind: 'library'; playback: PlaybackSource }
  | { kind: 'cloud'; publicPractice?: boolean; scope: PublishedQuestionScope; question: PublishedQuestion; preview?: (document: MelodyScore) => void }
  | { kind: 'upload'; choirId: string; key: string; file: File; locale: AppLocale };

type LoadFailure = 'unavailable' | 'invalid-upload';
type SourceState = { key: string; attempt: number } & (
  { document: MelodyScore; bytes: Uint8Array<ArrayBuffer>; name: string } | { error: LoadFailure } | { phase: 'download'; percent?: number }
);
type SourceRead = { bytes: Uint8Array; name: string; library?: Awaited<ReturnType<typeof resolveMusicXmlSource>>; save?: (bytes: Uint8Array<ArrayBuffer>, task: AbortSignal) => Promise<void> };
const attachmentChanged = (error: unknown) => error instanceof PracticeOpeningError && error.code === 'attachmentUpdated';

function sourceKey(source: MelodySource | null) {
  if (!source) return '';
  if (source.kind === 'library') {
    const { ownerKey, sessionId, choirId, score, attachment } = source.playback;
    return JSON.stringify([source.kind, ownerKey, sessionId, choirId, score.id, attachment.id, attachment.revision]);
  }
  if (source.kind === 'upload') return JSON.stringify([source.kind, source.key]);
  const { userId, choirId, sessionId } = source.scope;
  return JSON.stringify([source.kind, source.publicPractice, userId, choirId, sessionId, source.question.id, source.question.version]);
}

export function useMelodySource(source: MelodySource | null, canReadCloud: boolean, handlers: {
  onMemberDenied: () => void; onCopySaved: () => void; onQuestionMissing: (id: string, signal: AbortSignal) => void;
  onUploadUnavailable: () => void;
}) {
  const key = sourceKey(source);
  const currentSource = useEffectEvent(() => source);
  const [state, setState] = useState<SourceState>();
  const [attempt, setAttempt] = useState(0);
  if (state && state.key !== key) setState(undefined);
  const active = state?.key === key && state.attempt === attempt ? state : undefined;
  const current = active && 'document' in active ? active : null;
  const cloudAvailable = useEffectEvent(() => canReadCloud);
  const memberDenied = useEffectEvent(handlers.onMemberDenied);
  const copySaved = useEffectEvent(handlers.onCopySaved);
  const questionMissing = useEffectEvent(handlers.onQuestionMissing);
  const uploadUnavailable = useEffectEvent(handlers.onUploadUnavailable);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  const verifyLibrary = useRef<() => void>(undefined);
  const verifyOnReconnect = useEffectEvent(() => { if (canReadCloud && current) verifyLibrary.current?.(); });
  const retryCloudOnReconnect = useEffectEvent(() => {
    if (canReadCloud && (source?.kind === 'cloud' || source?.kind === 'library') && active && 'error' in active) retry();
  });
  useEffect(() => {
    verifyOnReconnect();
    const timer = setTimeout(() => retryCloudOnReconnect(), 0);
    return () => clearTimeout(timer);
  }, [canReadCloud]);
  useEffect(() => {
    const source = currentSource();
    if (!source) return;
    const lifetime = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(source.kind === 'cloud' ? 30_000 : MUSICXML_READ_TIMEOUT_MS)]);
    const playback = source.kind === 'library' ? source.playback : null;
    const choirId = source.kind === 'library' ? source.playback.choirId : source.kind === 'cloud' ? source.scope.choirId : source.choirId;
    const lease = playback ? acquirePlaybackPreparation(playback) : null;
    const navigationCurrent = captureNavigationIdentity();
    const revoke = () => { lifetime.abort(); setState({ key, attempt, error: 'unavailable' }); };
    const unobserve = onDriveChange(change => { if (playback && change.driveId === choirId && change.dropAuthority) revoke(); });
    const invalidateLibrary = (reason: unknown) => {
      if (!playback || lifetime.signal.aborted) return;
      clearPlaybackPreparation(playback);
      if (isSettingsReadDenied(reason)) void revokeOfflineMusicXml(playback).catch(() => undefined);
      revoke();
    };
    const verify = () => {
      if (!playback || !cloudAvailable() || document.visibilityState !== 'visible' || lifetime.signal.aborted) return;
      const authorityCurrent = captureNavigationIdentity();
      void readPlaybackAttachment(playback, lifetime.signal).then(fresh => {
        validateMusicXmlAttachment(playback, fresh);
      }).catch(reason => {
        if (lifetime.signal.aborted || !authorityCurrent() || (!isSettingsReadDenied(reason) && !attachmentChanged(reason))) return;
        invalidateLibrary(reason);
      });
    };
    verifyLibrary.current = verify;
    window.addEventListener('focus', verify);
    window.addEventListener('online', verify);
    const open = async (): Promise<SourceRead> => {
      if (source.kind === 'library' && lease) {
        const library = cloudAvailable() ? await resolveMusicXmlSource(source.playback, signal, lease, { onInvalidated: invalidateLibrary }) : undefined;
        const bytes = library?.bytes ?? await readOfflineMusicXml(source.playback, signal);
        if (!bytes) throw new Error('question_source_unavailable');
        return { bytes, name: source.playback.attachment.name, library };
      }
      if (source.kind === 'upload') {
        await validateMusicXmlFile(source.file, signal, source.locale);
        return { bytes: new Uint8Array(await source.file.arrayBuffer()), name: source.file.name };
      }
      if (source.kind === 'cloud') {
        const { question, scope } = source;
        const basic = source.publicPractice && publicExercises.find(item => item.id === question.id);
        if (basic) return { bytes: exerciseXml(basic.bars), name: question.snapshot.name };
        const cache = source.publicPractice ? null : await capturePublishedQuestionCopy(scope, question, lifetime.signal).catch(() => null);
        const bytes = await cache?.read().catch(() => null);
        signal.throwIfAborted();
        if (bytes && (cloudAvailable() || await offlinePlayerAssetsReady())) return { bytes, name: question.snapshot.name };
        if (!cloudAvailable()) throw new Error('question_source_unavailable');
        const reportDownload = (percent?: number) => {
          if (!signal.aborted) setState({ key, attempt, phase: 'download', percent });
        };
        const { response, body } = await diagnosticRead(`${source.publicPractice ? publicPath : publishedPath(choirId, question.exerciseType)}/${encodeURIComponent(question.id)}/score?version=${question.version}`,
          { signal, headers: source.publicPractice ? undefined : { 'x-same-page-owner-user-id': scope.userId } }, async (response, readSignal) => {
            const length = Number(response.headers.get('Content-Length'));
            const encoding = response.headers.get('Content-Encoding');
            // Fetch delivers decoded bytes. On a CORS fallback the encoding header may be hidden.
            const known = response.type === 'basic' && (!encoding || encoding === 'identity') &&
              Number.isSafeInteger(length) && length > 0 && length <= SIGHT_SINGING_SCORE_MAX_BYTES;
            let lastPercent: number | undefined;
            try {
              return await readBody(response, readSignal, undefined, loaded => {
                if (loaded > SIGHT_SINGING_SCORE_MAX_BYTES) throw new Error('question_source_too_large');
                const percent = known && loaded > 0 && loaded <= length ? Math.floor(loaded / length * 100) : undefined;
                if (percent === lastPercent) return;
                lastPercent = percent;
                reportDownload(percent);
              });
            } catch (error) {
              // A backup entry starts a fresh body, so discard this attempt's percentage.
              if (lastPercent !== undefined) reportDownload();
              throw error;
            }
          });
        if (!response.ok) {
          const error = await driveReadError(response);
          signal.throwIfAborted();
          if (isSettingsReadDenied(error) && error.status === 404) questionMissing(question.id, lifetime.signal);
          throw error;
        }
        if (!body) throw new Error('question_source_unavailable');
        return { bytes: body, name: question.snapshot.name, save: cache?.save };
      }
      throw new Error('question_source_unavailable');
    };
    void open().then(({ bytes: raw, name, library, save }) => {
      signal.throwIfAborted();
      if (playback && !navigationCurrent()) throw new Error('offline_identity_changed');
      if (raw.byteLength > SIGHT_SINGING_SCORE_MAX_BYTES) throw new Error('question_source_too_large');
      const bytes = raw.buffer instanceof ArrayBuffer ? new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) : Uint8Array.from(raw);
      const cached = library?.prepared;
      const prepared = cached && !('kind' in cached) ? cached : prepareMusicXmlForPlaybackBytes(bytes);
      const document = loadMelodyScore(prepared);
      // A catalog preview consumes the score once, without retaining it or saving an offline copy.
      if (source.kind === 'cloud' && source.preview) return source.preview(document);
      setState({ key, attempt, document, bytes, name });
      if (save) void prepareOfflinePlayerAssets(lifetime.signal).then(() => save(bytes, lifetime.signal))
        .then(() => { if (!lifetime.signal.aborted) copySaved(); }).catch(() => undefined);
      if (cached !== prepared) library?.retainPreparation?.(prepared);
    }).catch(error => {
      if (lifetime.signal.aborted) return;
      if (playback && navigationCurrent() && (isSettingsReadDenied(error) || attachmentChanged(error))) clearPlaybackPreparation(playback);
      if (source.kind === 'cloud' && isSightSingingMemberDenied(error)) memberDenied();
      const invalidUpload = source.kind === 'upload' && (error instanceof InvalidMusicXmlFileError || error instanceof MusicXmlError);
      setState({ key, attempt, error: invalidUpload ? 'invalid-upload' : 'unavailable' });
      if (source.kind === 'upload' && !invalidUpload) uploadUnavailable();
    });
    return () => {
      verifyLibrary.current = undefined;
      lifetime.abort(); lease?.release(); unobserve();
      window.removeEventListener('focus', verify);
      window.removeEventListener('online', verify);
    };
  }, [key, attempt]);
  const failure = active && 'error' in active ? active.error : undefined;
  return {
    document: current?.document ?? null, bytes: current?.bytes ?? null, name: current?.name ?? null,
    failed: Boolean(failure), invalidUpload: failure === 'invalid-upload', retry,
    download: active && 'phase' in active ? active : null,
  };
}
