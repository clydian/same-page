import { useMessages } from "../../i18n";
import { Component, lazy, Suspense, useEffect, useRef, useSyncExternalStore, type ReactNode } from 'react';
import { Link, useLocation, useMatch, useNavigate } from 'react-router-dom';
import { Button } from 'react-aria-components';
import { diagnosticCauseType, diagnosticErrorType, recordFailure } from '../diagnostics/diagnostics';
import { useUpdateStatus } from '../updates/use-update-status';
import { useAppNavigation, useExitLayer } from '../navigation/navigation-context';
import { playbackStore, setPlaybackView, stopPlayback } from './playback-store';
import { useClosePlayback } from './use-close-playback';
import { PlayerModuleLoadError } from './practice-error';
function loadPlayer<T>(load: () => Promise<T>) {
  return load().catch(cause => { throw new PlayerModuleLoadError('player_module_load_failed', { cause }); });
}
const MusicXmlPlayer = lazy(() => loadPlayer(() => import('./musicxml-player')));
const AudioPlayer = lazy(() => loadPlayer(() => import('./audio-player')));
export function PlaybackGate() {
  const t = useMessages("practice");
  const source = useSyncExternalStore(playbackStore.subscribe, playbackStore.getSnapshot);
  const { pathname } = useLocation();
  const previous = useRef(pathname);
  const base = source ? `/choirs/${source.choirId}` : '';
  const materials = useMatch('/choirs/:choirId/materials/:folderId?');
  const inLibrary = pathname === base || Boolean(materials && materials.params.choirId === source?.choirId);
  const allowed = source && (inLibrary || pathname === `${base}/scores/${source.score.id}`);
  const closePlayer = useClosePlayback(source);
  // Reader-launched practice is an exit layer on the current PDF. Library
  // practice already has its own history entry, so Back leaves that route.
  useExitLayer(Boolean(allowed && !inLibrary && source.attachment.kind === 'musicxml' && !source.fromLibrary),
    'overlay', destination => { if (!destination) closePlayer(); return true; });
  useEffect(() => {
    if (source && (!allowed || (previous.current.includes('/scores/') && inLibrary))) stopPlayback();
    previous.current = pathname;
  }, [pathname, allowed, source, inLibrary]);
  if (!allowed) return null;
  const opening = <aside className="playback-loading" aria-label={t("preparingPlayback")} style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 90, background: '#fcfdfb', color: '#31463a', padding: 8 }}>{t("openingPlayer")}<Button onPress={closePlayer}>{t("cancel")}</Button></aside>;
  return <PlaybackErrorBoundary key={playbackStore.getGeneration()} onClose={closePlayer}><Suspense fallback={opening}>
    {source.attachment.kind === 'musicxml'
      ? <MusicXmlPlayer key={`${playbackStore.getGeneration()}`} source={source} />
      : <AudioPlayer key={`${playbackStore.getGeneration()}`} source={source} />}
  </Suspense></PlaybackErrorBoundary>;
}

// The optional player is outside RouteContent: keep its errors outside the
// reader and its in-memory editors, and leave ReloadPrompt mounted.
class PlaybackErrorBoundary extends Component<{ children: ReactNode; onClose(): void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) {
    setPlaybackView('pdf');
    const moduleFailure = error instanceof PlayerModuleLoadError;
    recordFailure({ operation: 'other', category: 'internal', stage: moduleFailure ? 'request' : 'decode',
      step: 'attachment-entry', errorType: moduleFailure ? diagnosticCauseType(error) ?? diagnosticErrorType(error.cause) : diagnosticErrorType(error) });
  }
  render() { return this.state.failed ? <PlaybackFailure onClose={this.props.onClose} /> : this.props.children; }
}

function PlaybackFailure({ onClose }: { onClose(): void }) {
  const t = useMessages("practice");
  const update = useUpdateStatus();
  const navigation = useAppNavigation();
  const navigate = useNavigate();
  return <aside className="playback-loading" aria-label={t("playerLoadFailure")} style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 90, background: '#fcfdfb', color: '#31463a', padding: 8 }}>
    <p role="alert">{t("playerRecoveryInstructions")}</p>
    <p role="status">{t("updateStatus", { status: update.message })}</p>
    <Button onPress={onClose}>{t("closePlayer")}</Button>
    <Button onPress={() => navigation.afterEditing(() => {
      stopPlayback();
      void navigate('/about', { state: { recoverPlayer: true } });
    })}>{t("restorePlayer")}</Button>
    <Button isDisabled={["registering", "checking", "preparing", "applying", "unsupported"].includes(update.phase)} onPress={() => window.dispatchEvent(new Event('same-page-check-update'))}>{t("checkUpdates")}</Button>
    <Link to="/about">{t("aboutAndUpdates")}</Link>
  </aside>;
}
