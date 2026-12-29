import { isPartTimbre, type PartTimbre, type DefaultPartTimbre } from './part-timbre.ts';
export type { PartTimbre } from './part-timbre.ts';
import { assignPlaybackChannels, loadMusicXmlPlaybackScore, PlaybackChannelError, type MusicXmlPlaybackScore } from './engine.ts';
import { CollectionPlaybackError, createDocumentPlaybackApi as createPlaybackApi } from './document-playback.ts';
import { createPlayerSolfegeOverlay, focusedSolfegeBeats, type SolfegeFormat } from './solfege-degree.ts';
export type { SolfegeFormat } from './solfege-degree.ts';
import { clearHybridNotation, notationSurface, renderHybridNotation } from './hybrid-notation.ts';
import { defaultNotationScale, lyricFontSize, lyricSizeRange } from './notation-size.ts';
import * as alphaTab from '@coderline/alphatab';
import { applyMusicXmlTimbres, isMusicXmlInstrument } from './timbre-profile.ts';
import { musicXmlPartTimbres } from './musicxml-direction-timing.ts';
import { ScoreFollowSession, ScoreFollowScroll, playbackMillisecondsUntil, isPointerDrag } from './score-follow.ts';
import { playbackMeasureVisits } from './playback-measures.ts';
import { createPlaybackMeasureIndex, type PlayerMeasure } from './playback-measure-index.ts';
export type { PlayerMeasure } from './playback-measure-index.ts';
import { MusicXmlError, type MusicXmlErrorCode } from './format.ts';
import type { PreparedMusicXml, PreparedMusicXmlDocument } from './musicxml-direction-timing.ts';
import { isCompatibleMusicXmlPreparation } from './preparation-format.ts';
import { playbackAudioSession } from './playback-audio-session.ts';
export { CURRENT_IMPORT_INPUT_VERSION, isCompatibleMusicXmlPreparation } from './preparation-format.ts';

export interface PlayerPart { id: number; name: string; unnamed?: number; volume: number; baseVolume?: number; muted: boolean; solo: boolean; timbre?: PartTimbre; defaultTimbre?: DefaultPartTimbre | null; canChangeTimbre?: boolean }
export type SolfegePart = number | 'exclude-instruments' | null;
export type SolfegeCoverage = 'complete' | 'focused';
type PlayerMessageCode =
  | MusicXmlErrorCode
  | PlaybackChannelError["code"]
  | CollectionPlaybackError["code"]
  | "preparingScore"
  | "loadingSoundfont"
  | "generatingPlayback"
  | "layingOutScore"
  | "playerPreparationTimeout"
  | "playerResourceFailure"
  | "scorePlaybackFailure"
  | "scorePreparationFailure"
  | "readFailure";

export interface PlayerState {
  status: 'preparing' | 'ready' | 'error'; message: string; messageCode?: PlayerMessageCode; playing: boolean;
  timbreLoading?: boolean;
  loadingProgress?: { loaded: number; total: number };
  audioHint?: string;
  parts: PlayerPart[]; measures: PlayerMeasure[]; sourceMeasureCount?: number; measure: number; speed: number;
  tempo?: { bpm: number; unit: number }; metronome?: boolean; beatVolume?: number; countIn?: boolean; countInBeat?: number; countInBeats?: number;
  notationScale: number; previewing?: boolean; solfege?: boolean; solfegeMode?: 'annotation' | 'hybrid'; solfegePart?: SolfegePart;
  solfegeFormat?: SolfegeFormat; solfegeCoverage?: SolfegeCoverage;
  focus: number | null | 'custom'; otherVolume?: number; focusVolume?: number; following?: boolean;
  loop: { start: number; end: number } | null;
}
export interface PlayerSession {
  playPause(): void; pause(): void; seek(index: number): void; seekSource?(source: number): void; seekAt(x: number, y: number): void; speed(value: number): void;
  rhythm(value: { metronome?: boolean; countIn?: boolean; volume?: number }): void;
  mix(id: number, value: Partial<Pick<PlayerPart, 'volume' | 'muted' | 'solo'>>): void;
  timbre(id: number, value: PartTimbre): void;
  notationScale(value: number): void;
  /** Re-layout lyrics only; keeps the loaded model and audio transport. */
  lyricSize?(value: number): void;
  /** Display only; keeps the existing playback and source model. */
  notationTheme?(theme: "original" | "inverted"): void;
  solfege(visible: boolean, part?: SolfegePart, mode?: PlayerState['solfegeMode'], options?: { format?: SolfegeFormat; coverage?: SolfegeCoverage }): void;
  focus(id: number | null): void; focusOther(volume: number): void; follow(): void; suspendFollow(): void;
  /** Preview a notation range, scrolling to index without seeking audio. Null cancels. */
  previewMeasure(index: number | null, range?: { start: number; end: number }): void;
  /** Enable the last applied range (initially the whole score), set a range, or pass null to disable. */
  loop(start?: number | null, end?: number): void;
  getSnapshot(): PlayerState; subscribe(listener: () => void): () => void; dispose(): void;
}
export interface PlayerOptions {
  scrollElement?: HTMLElement;
  prepared?: PreparedMusicXmlDocument;
  onPrepared?(prepared: PreparedMusicXmlDocument): void;
  /** Fired once after actual notation and its first system bounds are available. */
  onFirstReadableSystem?(): void;
  /** Local timing hooks contain no source names, content or persistent identity. */
  onLoadingStage?(stage: PlayerLoadingStage): void;
}
export type PlayerLoadingStage = 'source-prepared' | 'model-ready' | 'midi-ready' | 'soundfont-ready' | 'first-system' | 'ready' | 'play-request' | 'playing';
const clamp = (value: number) => Math.min(1, Math.max(0, value));

/** The host owns source authorization, bounded preparation reuse and navigation. */
export function createPlayerSession(element: HTMLElement, bytes: Uint8Array, options: PlayerOptions = {}): PlayerSession {
  let disposed = false;
  const loadingStages = new Set<PlayerLoadingStage>();
  const loadingStage = (stage: PlayerLoadingStage) => {
    if (disposed || state.status === 'error' || loadingStages.has(stage)) return;
    if (stage !== 'play-request' && stage !== 'playing') loadingStages.add(stage);
    try { options.onLoadingStage?.(stage); } catch { /* A timing sink cannot affect practice playback. */ }
  };
  let state: PlayerState = { status: 'preparing', message: '正在处理乐谱…', messageCode: 'preparingScore', playing: false, parts: [], measures: [], measure: 0, speed: 1, notationScale: defaultNotationScale, solfegePart: null, focus: null, otherVolume: .25, following: true, loop: null };
  let inactiveLoop: PlayerState['loop'] = null;
  const listeners = new Set<() => void>();
  const update = (next: Partial<PlayerState>) => {
    if (disposed) return;
    state = { ...state, ...next };
    listeners.forEach(listener => listener());
  };
  const viewport = options.scrollElement;
  const audioSession = playbackAudioSession();
  const follow = new ScoreFollowSession();
  let pointer: { x: number; y: number } | null = null, dragged = false;
  const api = createPlaybackApi(element, {
    core: { fontDirectory: '/font/', engine: 'svg', includeNoteBounds: true },
    importer: { mergePartGroupsInMusicXml: false },
    // Give enlarged lyrics room between beats, including ragged final systems.
    display: { scale: defaultNotationScale, stretchForce: 1.5, resources: {
      secondaryGlyphColor: '#000000', barNumberColor: '#78867b',
      // Native lyric measurement and lane height must use the same larger font
      // as painting; keep other notation fonts at their existing sizes.
      elementFonts: new Map([['EffectLyrics', `italic ${lyricFontSize(lyricSizeRange.standard)}px Georgia, serif`]]),
    } },
    // Keep enough samples queued for the Worklet across a long UI task.
    player: { bufferTimeInMilliseconds: 1800, playerMode: alphaTab.PlayerMode.EnabledSynthesizer, soundFont: '/soundfont/sonivox.sf2', enableCursor: true,
      enableAnimatedBeatCursor: true, enableElementHighlighting: true, enableUserInteraction: false,
      scrollElement: viewport ?? element, scrollMode: alphaTab.ScrollMode.Off },
  });
  const originalColors = { ...api.settings.display.resources };
  const play = () => {
    update({ audioHint: audioSession.request() });
    api.play();
  };
  let notationTheme = "original";
  api.masterVolume = .72;
  api.metronomeVolume = 0; api.countInVolume = 0;
  let pendingCountIn = false;
  let pauseRequested = false;
  let playRequested = false;
  let pendingSeek: { tick: number; resume: boolean } | null = null;
  let awaitingPause = false;
  let seekReplyTick: number | null = null;
  let countInActive = false;
  let countInRequest = 0;
  let heldCursor: typeof api.customCursorHandler;
  const sourceIndex = (bar: alphaTab.model.MasterBar) => api.isCollection ? api.sourceIndex(bar) : bar.index;
  const stopCountIn = () => {
    countInActive = false; api.countInVolume = 0;
    if (heldCursor) {
      if (api.customCursorHandler === heldCursor) api.customCursorHandler = undefined;
      heldCursor = undefined;
    }
    update({ countInBeat: 0, countInBeats: 0 });
  };
  const start = () => {
    pauseRequested = false;
    if (pendingSeek) { pendingSeek.resume = true; return; }
    playRequested = true;
    const count = pendingCountIn && state.countIn && (state.beatVolume ?? .5) > 0;
    pendingCountIn = false; countInActive = Boolean(count); if (count) countInRequest++;
    api.countInVolume = count ? state.beatVolume ?? .5 : 0;
    if (count) {
      const request = countInRequest;
      // Seek replies can schedule a native forward animation before count-in
      // starts. Hold its public cursor handler until actual main audio begins.
      heldCursor = {
        onAttach() {}, onDetach() {},
        placeBarCursor(cursor, bounds) {
          if (!countInActive || request !== countInRequest) return;
          const bar = bounds.barBounds.masterBarBounds.visualBounds;
          cursor.setBounds(bar.x, bar.y, bar.w, bar.h);
        },
        placeBeatCursor(cursor, bounds) {
          if (!countInActive || request !== countInRequest) return;
          const bar = bounds.barBounds.masterBarBounds.visualBounds;
          cursor.transitionToX(0, bounds.onNotesX);
          cursor.setBounds(bounds.onNotesX, bar.y, 1, bar.h);
        },
        transitionBeatCursor(cursor, bounds, startX) {
          this.placeBeatCursor(cursor, bounds, startX);
        },
      };
      api.customCursorHandler = heldCursor;
      update({ countInBeat: 1, countInBeats: api.tickCache?.masterBars[state.measure]?.masterBar.timeSignatureNumerator ?? 4 });
    }
    loadingStage('play-request'); play();
  };
  let previewOverlays: HTMLDivElement[] = [];
  const clearPreviewMarkers = () => { previewOverlays.forEach(marker => marker.remove()); previewOverlays = []; };
  let preview: { playing: boolean; scrollTop: number; scrollLeft: number; restoreView?: () => void; index: number; range: { start: number; end: number } } | null = null;
  const followScroll = new ScoreFollowScroll(viewport);
  let anticipatedSystem: number | null = null;
  let lastPositionIndex = -1;
  const cancelFollowScroll = () => { followScroll.cancel(); anticipatedSystem = null; };
  let followedSystem: number | null = null;
  let layingOut = false;
  // Collection lookups return translated copies; layout y identifies a row until reflow.
  const systemKey = (system: { realBounds: { y: number } }) => system.realBounds.y;
  const systemPosition = (system: { realBounds: { y: number; h: number } }) => {
    if (!viewport) return null;
    const origin = element.getBoundingClientRect(), view = viewport.getBoundingClientRect();
    const scale = element.offsetWidth ? origin.width / element.offsetWidth : 1;
    const clearance = Math.max(16, parseFloat(viewport.ownerDocument?.defaultView?.getComputedStyle(viewport).scrollPaddingTop ?? '') || 0);
    const top = origin.top + system.realBounds.y * scale, bottom = top + system.realBounds.h * scale;
    if (!Number.isFinite(top) || !Number.isFinite(bottom)) return null;
    return { target: viewport.scrollTop + top - view.top - clearance,
      readable: top >= view.top + clearance - 1 && bottom <= view.bottom - 8 };
  };
  const scrollToMeasure = (index: number, clearance = 16) => {
    cancelFollowScroll();
    clearance = Math.max(clearance, parseFloat(viewport?.ownerDocument?.defaultView?.getComputedStyle(viewport).scrollPaddingTop ?? '') || 0);
    const masterBar = api.tickCache?.masterBars[index]?.masterBar;
    if (masterBar) api.ensureMeasure?.(masterBar);
    const measureBounds = masterBar && api.boundsLookup?.findMasterBar(masterBar);
    followedSystem = measureBounds?.staffSystemBounds ? systemKey(measureBounds.staffSystemBounds) : null;
    const bounds = measureBounds?.realBounds ?? measureBounds?.staffSystemBounds?.realBounds;
    if (viewport && bounds) {
      const origin = element.getBoundingClientRect(), view = viewport.getBoundingClientRect();
      const scale = element.offsetWidth ? origin.width / element.offsetWidth : 1;
      followScroll.move(viewport.scrollTop + origin.top + bounds.y * scale - view.top - clearance);
      if (scale > 1) {
        const left = origin.left + bounds.x * scale, right = left + bounds.w * scale;
        viewport.scrollLeft += left < view.left ? left - view.left : right > view.right ? right - view.right : 0;
      }
    }
  };
  let measureLabels: string[] = [];
  let customMeasureLabels = false;
  let readableSystemReported = false;
  let musicalSystemRendered = false;
  const reportReadableSystem = () => {
    if (disposed || state.status === 'error' || readableSystemReported || !musicalSystemRendered || !(options.onFirstReadableSystem || options.onLoadingStage)) return;
    const system = api.boundsLookup?.staffSystems[0];
    if (!system?.bars.some(master => master.bars.some(bar => bar.beats.length > 0)) || !element.querySelector('.at-surface svg')) return;
    readableSystemReported = true; notationObserver?.disconnect(); loadingStage('first-system');
    try { options.onFirstReadableSystem?.(); } catch { /* Optional host scheduling cannot fail the session. */ }
  };
  // The native API installs this partial's DOM before notifying this listener.
  // Header/footer SVGs have no master bars; notation may use text/rect with no paths.
  api.renderer.partialRenderFinished.on(result => {
    if (disposed || result.firstMasterBarIndex < 0 || typeof result.renderResult !== 'string' || !/<svg(?:\s|>)/.test(result.renderResult)) return;
    musicalSystemRendered = true; reportReadableSystem();
  });
  const notationObserver = options.onFirstReadableSystem || options.onLoadingStage ? new MutationObserver(reportReadableSystem) : null;
  notationObserver?.observe(element, { childList: true, subtree: true });
  let measureOverlay: HTMLDivElement | null = null;
  let degreeOverlay: ReturnType<typeof createPlayerSolfegeOverlay> | null = null;
  const instruments = new WeakSet<alphaTab.model.Track>();
  const focusedBeats = new WeakMap<alphaTab.model.Track, Set<alphaTab.model.Beat>>();
  const isFocused = (beat: alphaTab.model.Beat) => {
    const track = beat.voice.bar.staff.track;
    let selected = focusedBeats.get(track);
    if (!selected) { selected = focusedSolfegeBeats(track); focusedBeats.set(track, selected); }
    return selected.has(beat);
  };
  function* renderedSolfegeBeats(lookup: Pick<alphaTab.rendering.BoundsLookup, 'findBeats'>, score: alphaTab.model.Score) {
    const part = state.solfegePart ?? null;
    const scores = api.isCollection && typeof part !== 'number' ? api.renderedScores : [score];
    for (const entry of scores) for (const track of entry.tracks) {
      if (part === 'exclude-instruments' ? instruments.has(track) : part !== null && track.index !== part) continue;
      for (const staff of track.staves) for (const bar of staff.bars) for (const voice of bar.voices) for (const beat of voice.beats) {
        if (state.solfegeCoverage === 'focused' && !isFocused(beat)) continue;
        for (const bounds of lookup.findBeats(beat) ?? []) if (bounds.notes?.length) yield bounds;
      }
    }
  }
  const hybridBeats = new Map<number, alphaTab.rendering.BeatBounds[]>();
  const renderedHybrid = new WeakMap<SVGSVGElement, number>();
  let solfegeRevision = 0;
  let solfegeObserver: MutationObserver | undefined;
  const syncSolfegeSurfaces = () => {
    if (!solfegeObserver || disposed || layingOut) return;
    const format = state.solfegeFormat ?? 'number';
    for (const svg of element.querySelectorAll<SVGSVGElement>(notationSurface)) {
      if (renderedHybrid.get(svg) === solfegeRevision) continue;
      if (renderedHybrid.delete(svg)) clearHybridNotation(svg);
      if (hybridBeats.size && svg.getBoundingClientRect().width > 0) {
        renderHybridNotation(element, svg, hybridBeats, state.notationScale, format);
        renderedHybrid.set(svg, solfegeRevision);
      }
    }
    degreeOverlay?.alignRenderedHeads();
  };
  const resetSolfege = () => {
    solfegeRevision++;
    degreeOverlay?.element.remove(); degreeOverlay = null;
    hybridBeats.clear();
  };
  const renderDegrees = () => {
    if (disposed || layingOut) return;
    degreeOverlay?.element.remove(); degreeOverlay = null;
    hybridBeats.clear();
    if (state.solfege && api.score && api.boundsLookup) {
      const beats = renderedSolfegeBeats(api.boundsLookup, api.score);
      if (state.solfegeMode === 'hybrid') {
        for (const bounds of beats) {
          const entries = hybridBeats.get(bounds.beat.id);
          if (entries) entries.push(bounds);
          else hybridBeats.set(bounds.beat.id, [bounds]);
        }
      } else {
        const heads = (function* () { for (const bounds of beats) yield* bounds.notes ?? []; })();
        degreeOverlay = createPlayerSolfegeOverlay(element, heads, state.notationScale, state.solfegeFormat ?? 'number');
        element.append(degreeOverlay.element);
      }
    }
    syncSolfegeSurfaces();
  };
  const renderMeasureLabels = () => {
    measureOverlay?.remove(); measureOverlay = null;
    if (disposed || !customMeasureLabels || !api.boundsLookup) return;
    const overlay = document.createElement('div');
    overlay.className = 'practice-measure-overlay'; overlay.setAttribute('aria-hidden', 'true');
    const indices = api.isCollection ? api.renderedScores.flatMap(score => score.masterBars.map(sourceIndex)) : measureLabels.map((_, index) => index);
    indices.forEach(index => {
      const text = measureLabels[index];
      const bar = api.boundsLookup?.findMasterBarByIndex(index)?.bars[0];
      if (!bar) return;
      const label = document.createElement('span'); label.className = 'practice-measure-label'; label.textContent = text;
      label.style.left = `${bar.beats[0]?.realBounds.x ?? bar.realBounds.x}px`;
      label.style.top = `${bar.realBounds.y - 2}px`;
      label.style.fontSize = `${11 * state.notationScale}px`;
      overlay.append(label);
    });
    element.append(overlay); measureOverlay = overlay;
  };
  // Worker bounds arrive after renderFinished. Never use the previous layout's coordinates.
  // Keep the visible system in place after reflow, including viewport resizes.
  let anchor: { bar: number; offset: number } | null = null;
  const captureAnchor = () => {
    if (api.isCollection || !viewport || !api.boundsLookup || state.following || anchor) return;
    const top = viewport.getBoundingClientRect().top;
    const origin = element.getBoundingClientRect().top;
    const system = api.boundsLookup.staffSystems.find(system => origin + system.realBounds.y + system.realBounds.h > top);
    if (system?.bars[0]) anchor = { bar: system.bars[0].index, offset: origin + system.realBounds.y - top };
  };
  api.renderStarted.on(() => { cancelFollowScroll(); layingOut = true; followedSystem = null; musicalSystemRendered = false; captureAnchor(); resetSolfege(); measureOverlay?.remove(); measureOverlay = null; });
  api.postRenderFinished.on(() => {
    layingOut = false;
    renderDegrees(); renderMeasureLabels();
    if (preview) markRange(preview.range.start, preview.range.end); else highlightLoop();
    reportReadableSystem();
    if (disposed || !viewport) return;
    if (preview) { anchor = null; showPreview(preview.index); return; }
    if (anchor) {
      const bounds = api.boundsLookup?.findMasterBarByIndex(anchor.bar)?.staffSystemBounds?.realBounds;
      if (bounds) viewport.scrollTop += element.getBoundingClientRect().top + bounds.y - viewport.getBoundingClientRect().top - anchor.offset;
      anchor = null;
    } else if (state.following && state.status === 'ready') {
      if (state.measure > 0 || state.playing) scrollToMeasure(state.measure);
      else ensureSystemVisible();
    }
  });

  const setFollow = (enabled: boolean) => {
    cancelFollowScroll();
    if (enabled) follow.restore(); else follow.suspend();
    update({ following: enabled });
    if (enabled && state.status === 'ready') scrollToMeasure(state.measure);
  };
  const intent = () => { cancelFollowScroll(); anchor = null; follow.noteManualScrollIntent(performance.now()); };
  const keyDown = (event: KeyboardEvent) => {
    if (!event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) intent();
  };
  const pointerDown = (event: PointerEvent) => { pointer = { x: event.clientX, y: event.clientY }; dragged = false; };
  const pointerMove = (event: PointerEvent) => { if (pointer && isPointerDrag(pointer, { x: event.clientX, y: event.clientY })) { dragged = true; intent(); } };
  const pointerUp = () => { pointer = null; dragged = false; };
  const scroll = () => { if (follow.shouldSuspendForScroll(performance.now(), dragged)) setFollow(false); };
  viewport?.addEventListener('wheel', intent, { passive: true });
  viewport?.addEventListener('touchmove', intent, { passive: true });
  viewport?.addEventListener('keydown', keyDown);
  viewport?.addEventListener('pointerdown', pointerDown);
  viewport?.addEventListener('pointermove', pointerMove);
  viewport?.addEventListener('pointerup', pointerUp);
  viewport?.addEventListener('pointercancel', pointerUp);
  viewport?.addEventListener('scroll', scroll, { passive: true });
  const ensureSystemVisible = () => {
    cancelFollowScroll();
    if (!state.following || state.status !== 'ready' || preview || layingOut) return;
    const master = api.tickCache?.masterBars[state.measure]?.masterBar;
    const system = master && api.boundsLookup?.findMasterBar(master)?.staffSystemBounds;
    const position = system && systemPosition(system);
    if (position && !position.readable) followScroll.move(position.target);
  };
  const visibilityChanged = () => { cancelFollowScroll(); followedSystem = null; };
  viewport?.addEventListener('samepage:notation-clearance', ensureSystemVisible);
  viewport?.ownerDocument?.addEventListener('visibilitychange', visibilityChanged);
  let worker: Worker | null = null;
  const fail = (message: string, messageCode: PlayerMessageCode) => {
    if (disposed || state.status === 'error') return;
    cancelFollowScroll(); clearTimeout(deadline); worker?.terminate(); notationObserver?.disconnect(); stopCountIn(); api.pause(); audioSession.release(); update({ status: 'error', message, messageCode, playing: false });
  };
  // Soundfont transfer and synthesis preparation can exceed a minute on slow links.
  // Still bound each attempt; disposal and explicit retry cancel the old session.
  const deadline = setTimeout(() => fail('准备播放用时过长，请检查网络后重试。', 'playerPreparationTimeout'), 180_000);
  api.error.on(error => fail(error instanceof Error ? error.message : '播放资源加载失败，请重试。', error instanceof CollectionPlaybackError ? error.code : 'playerResourceFailure'));
  let modelReady = false, midiReady = false, soundfontReady = false;
  let soundfontProgress: PlayerState['loadingProgress'];
  const reportPreparation = () => {
    if (disposed || state.status !== 'preparing') return;
    update({ message: !modelReady ? '正在处理乐谱…' : !soundfontReady ? '正在加载音色…'
      : !midiReady ? '正在生成播放数据…' : '正在完成谱面排版…',
      messageCode: !modelReady ? 'preparingScore' : !soundfontReady ? 'loadingSoundfont'
        : !midiReady ? 'generatingPlayback' : 'layingOutScore',
      loadingProgress: modelReady && !soundfontReady ? soundfontProgress : undefined });
  };
  api.soundFontLoad.on(event => {
    if (Number.isFinite(event.loaded) && Number.isFinite(event.total) && event.total > 0 && event.loaded >= 0) {
      const next = { loaded: Math.min(event.loaded, event.total), total: event.total };
      if (soundfontProgress && Math.floor(next.loaded / next.total * 100) === Math.floor(soundfontProgress.loaded / soundfontProgress.total * 100)) return;
      soundfontProgress = next;
    }
    reportPreparation();
  });
  const applyMix = (parts: PlayerPart[], focus = state.focus, otherVolume = state.otherVolume ?? .25, focusVolume = state.focusVolume) => {
    const effective = parts.map(part => ({ ...part, volume: typeof focus === 'number' ? part.id !== focus ? otherVolume : focusVolume ?? part.baseVolume ?? part.volume : part.baseVolume ?? part.volume }));
    if (api.score) for (const part of effective) {
      const track = api.score.tracks[part.id];
      api.changeTrackVolume([track], part.volume); api.changeTrackMute([track], part.muted); api.changeTrackSolo([track], part.solo);
    }
    update({ parts: effective, focus, otherVolume, focusVolume });
  };
  let visibleScore: alphaTab.model.Score | null = null;
  const savedMixes = new WeakMap<alphaTab.model.Score, Pick<PlayerState, 'parts' | 'focus' | 'focusVolume' | 'otherVolume' | 'solfegePart'>>();
  const showScore = (score: alphaTab.model.Score) => {
    if (visibleScore === score) return;
    const generalScope = state.solfegePart === 'exclude-instruments' ? 'exclude-instruments' : null;
    if (visibleScore) savedMixes.set(visibleScore, { parts: state.parts, focus: state.focus, focusVolume: state.focusVolume, otherVolume: state.otherVolume, solfegePart: state.solfegePart });
    if (typeof state.solfegePart === 'number' || typeof savedMixes.get(score)?.solfegePart === 'number') resetSolfege();
    visibleScore = score;
    const saved = savedMixes.get(score);
    if (saved) update(generalScope ? { ...saved, solfegePart: generalScope } : saved);
    else {
      const names = score.tracks.map((track, index) => track.name || `声部 ${index + 1}`), occurrences = new Map<string, number>();
      update({ focus: null, focusVolume: undefined, otherVolume: .25, solfegePart: generalScope, parts: score.tracks.map((track, id) => {
        const name = names[id], key = name.trim().toLowerCase(), occurrence = (occurrences.get(key) ?? 0) + 1;
        occurrences.set(key, occurrence);
        return { id, timbre: api.partTimbre(id), defaultTimbre: api.partDefaultTimbre(id), canChangeTimbre: !track.isPercussion, unnamed: track.name ? undefined : id + 1, name: names.filter(value => value.trim().toLowerCase() === key).length > 1 ? `${name} ${occurrence}` : name, volume: .75, baseVolume: .75, muted: false, solo: false };
      }) });
    }
    if (state.status === 'ready') applyMix(state.parts);
    renderDegrees();
  };
  api.scoreLoaded.on(showScore);
  let measureIndex: ReturnType<typeof createPlaybackMeasureIndex> | undefined;
  const ready = () => {
    if (disposed || state.status === 'error' || state.status === 'ready' || !api.isReadyForPlayback || !api.score) return;
    const bars = api.tickCache?.masterBars ?? [];
    const visits = api.isCollection ? api.playbackVisits
      : playbackMeasureVisits(bars.map(item => String(measureLabels[item.masterBar.index] ?? item.masterBar.index + 1)));
    const index = createPlaybackMeasureIndex(bars, visits, sourceIndex);
    clearTimeout(deadline); applyMix(state.parts);
    measureIndex = index;
    update({ status: 'ready', message: '', messageCode: undefined, loadingProgress: undefined, measures: index.measures, sourceMeasureCount: api.isCollection ? undefined : api.score.masterBars?.length, tempo: api.tempoAt(0), metronome: false, beatVolume: .5, countIn: false }); loadingStage('ready');
    // Playback and layout can finish in either order. Keep the title in view
    // when the first system already fits, even after a reflow.
    ensureSystemVisible();
  };
  element.addEventListener('alphaTab.midiFileLoaded', ready);
  api.playerReady.on(ready);
  api.midiLoaded.on(() => { update({ parts: state.parts.map(part => ({ ...part, defaultTimbre: api.partDefaultTimbre(part.id) })) }); midiReady = true; loadingStage('midi-ready'); reportPreparation(); });
  api.soundFontLoaded.on(() => { soundfontReady = true; loadingStage('soundfont-ready'); reportPreparation(); });
  api.playerStateChanged.on(event => {
    const playing = event.state === alphaTab.synth.PlayerState.Playing;
    if (disposed || state.status === 'error') return;
    // Worker pause replies can arrive after a preview has requested a resume.
    // Reassert the declaration at actual playback entry as well.
    if (playing) audioSession.request(); else audioSession.release();
    playRequested = playing;
    if (!playing) { cancelFollowScroll(); followedSystem = null; }
    update({ playing }); if (playing) loadingStage('playing');
    if (!playing && awaitingPause) {
      awaitingPause = false;
      const seek = pendingSeek; pendingSeek = null;
      if (seek) {
        // alphaTab's earlier pause listener queues a rewind to the old beat.
        // Queue our destination after that rewind, then resume from this seek.
        seekReplyTick = seek.tick; api.tickPosition = seek.tick;
        if (seek.resume) start();
      }
    }
  });
  api.playerPositionChanged.on(event => {
    if (disposed || pendingSeek) return;
    if (event.countInBeats > 0) {
      if (countInActive && event.countInId === countInRequest) { update({ countInBeat: event.countInBeat, countInBeats: event.countInBeats }); }
      return;
    }
    if (countInActive) {
      if (event.countInFinished && event.countInId === countInRequest) {
        // The synthesizer may already have buffered beyond the exact start tick.
        seekReplyTick = null; stopCountIn();
      } else return; // Ignore old main-position replies while the new target is counting in.
    }
    if (seekReplyTick !== null) {
      if (event.isSeek && Math.abs(event.currentTick - seekReplyTick) > 1) return;
      seekReplyTick = null;
    }
    const measure = measureIndex?.atTick(event.currentTick);
    if (!measure) return;
    const { index } = measure;
    const tempo = api.tempoAt(event.currentTick);
    if (index !== state.measure || tempo.bpm !== state.tempo?.bpm || tempo.unit !== state.tempo?.unit) update({ measure: index, tempo });
    if (state.following && viewport && !preview && !layingOut) {
      const master = api.tickCache?.masterBars[index]?.masterBar;
      if (master) api.ensureMeasure?.(master);
      const measure = master && api.boundsLookup?.findMasterBar(master);
      const system = measure?.staffSystemBounds;
      // Retry unavailable bounds at the first position that can locate the system.
      if (!system) return;
      const discontinuity = event.isSeek || index < lastPositionIndex || index > lastPositionIndex + 1;
      lastPositionIndex = index;
      if (discontinuity) cancelFollowScroll();
      const key = systemKey(system);
      if (key !== followedSystem || discontinuity) {
        if (anticipatedSystem === key) followScroll.finish(); else followScroll.cancel();
        anticipatedSystem = null;
        const position = systemPosition(system);
        if (!position) { followedSystem = null; return; }
        followedSystem = key;
        if (!position.readable) followScroll.move(position.target);
      }
      if (!state.playing || pauseRequested || discontinuity || follow.shouldSuspendForScroll(performance.now(), dragged) || state.loop && index >= state.loop.end) return;
      const current = api.tickCache?.masterBars[index], next = api.tickCache?.masterBars[index + 1];
      if (!current || !next || current.masterBar.score !== next.masterBar.score || sourceIndex(next.masterBar) !== sourceIndex(current.masterBar) + 1) return;
      const nextSystem = api.boundsLookup?.findMasterBar(next.masterBar)?.staffSystemBounds;
      if (!nextSystem || systemKey(nextSystem) === key) return;
      const remaining = playbackMillisecondsUntil(current, event.currentTick, next.start, tempo.bpm, state.speed);
      // Use the actual next playback boundary, not the length of a beat. A late
      // notification or missing clock/geometry falls back to immediate entry.
      if (remaining === null || remaining <= 0 || remaining > ScoreFollowScroll.windowMs) return;
      const nextKey = systemKey(nextSystem);
      const systems = api.boundsLookup?.staffSystems ?? [];
      const currentRow = systems.findIndex(row => systemKey(row) === key);
      if (currentRow < 0 || systems.findIndex(row => systemKey(row) === nextKey) !== currentRow + 1) return;
      if (nextKey === anticipatedSystem) {
        if (remaining <= ScoreFollowScroll.settleMs) followScroll.finish();
        return;
      }
      const position = systemPosition(nextSystem);
      if (!position || position.readable || viewport.ownerDocument?.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const now = viewport.ownerDocument?.defaultView?.performance.now();
      if (now === undefined) return;
      anticipatedSystem = nextKey;
      // Leave a render-frame margin; fresh position replies also complete the
      // same move before the first beat if rAF notifications are less frequent.
      followScroll.move(position.target, now + remaining - ScoreFollowScroll.settleMs);
    }
  });
  const render = async (document: PreparedMusicXmlDocument) => {
    if (disposed || state.status === 'error') return;
    try {
      loadingStage('source-prepared');
      const inputs: PreparedMusicXml[] = 'kind' in document && document.kind === 'opus' ? document.scores : [document as PreparedMusicXml];
      measureLabels = inputs.flatMap((prepared, piece) => {
        if (prepared.measureLabels !== undefined) return prepared.measureLabels.map(label => inputs.length > 1 ? `${piece + 1}-${label}` : label);
        const xml = new DOMParser().parseFromString(new TextDecoder().decode(prepared.bytes), 'application/xml');
        const part = Array.from(xml.documentElement.children).find(node => node.localName === 'part');
        return Array.from(part?.children ?? []).filter(node => node.localName === 'measure').map((node, index) => inputs.length > 1 ? `${piece + 1}-${node.getAttribute('number')?.trim() || index + 1}` : node.getAttribute('number')?.trim() || String(index + 1));
      });
      customMeasureLabels = measureLabels.some((label, index) => label !== String(index + 1));
      const scores: MusicXmlPlaybackScore[] = [];
      for (const prepared of inputs) {
        const imported = loadMusicXmlPlaybackScore(prepared, api.settings);
        const { score } = imported;
        // Reflow follows the viewport rather than print-system/page breaks from the source.
        for (const track of score.tracks) track.lineBreaks?.clear();
        // For custom source numbering and repeated visits,
        // replace those glyphs with labels positioned from the same post-render bounds.
        score.stylesheet.barNumberDisplay = alphaTab.model.BarNumberDisplay.AllBars;
        if (customMeasureLabels) for (const track of score.tracks) for (const staff of track.staves) for (const bar of staff.bars) bar.barNumberDisplay = alphaTab.model.BarNumberDisplay.Hide;
        assignPlaybackChannels(score.tracks);
        const partTimbres = musicXmlPartTimbres(prepared);
        for (const track of score.tracks) if (isMusicXmlInstrument(track, partTimbres[track.index])) instruments.add(track);
        applyMusicXmlTimbres(score.tracks, partTimbres);
        scores.push(imported);
        if (inputs.length > 1) await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (disposed) return;
      }
      showScore(scores[0].score);
      modelReady = true; reportPreparation();
      loadingStage('model-ready'); api.renderScores(scores);
    } catch (error) { const code = error instanceof PlaybackChannelError || error instanceof MusicXmlError ? error.code : undefined;
      fail(error instanceof Error ? error.message : '无法播放此乐谱。', code ?? 'scorePlaybackFailure'); }
  };
  if (options.prepared && isCompatibleMusicXmlPreparation(options.prepared)) queueMicrotask(() => render(options.prepared!));
  else {
    worker = new Worker(new URL('./prepare.worker.js', import.meta.url), { type: 'module' });
    worker.onerror = () => fail('无法准备乐谱，请重试。', 'scorePreparationFailure');
    worker.onmessage = (event: MessageEvent<{ error?: string; code?: MusicXmlErrorCode; prepared?: PreparedMusicXmlDocument }>) => {
      worker?.terminate();
      if (disposed || state.status === 'error') return;
      if (event.data.error || !event.data.prepared) { fail(event.data.error ?? '读取失败。', event.data.code ?? 'readFailure'); return; }
      options.onPrepared?.(event.data.prepared); render(event.data.prepared);
    };
    const copy = bytes.slice(); worker.postMessage(copy, [copy.buffer]);
  }
  const highlight = (start: number, end: number) => {
    if (api.isCollection) { markRange(start, end); return; }
    const first = api.tickCache?.masterBars[start]?.masterBar.index;
    const last = api.tickCache?.masterBars[end]?.masterBar.index;
    const bars = api.score?.tracks[0]?.staves?.[0]?.bars;
    const from = first === undefined ? undefined : bars?.[first]?.voices[0]?.beats[0];
    const to = last === undefined ? undefined : bars?.[last]?.voices[0]?.beats.at(-1);
    if (from && to) api.highlightPlaybackRange(from, to);
  };
  const markRange = (start: number, end: number) => {
    clearPreviewMarkers();
    const seen = new Set<number>();
    const rectangles: { x: number; y: number; w: number; h: number }[] = [];
    for (let index = start; index <= end; index++) {
      const master = api.tickCache?.masterBars[index]?.masterBar;
      if (!master || seen.has(sourceIndex(master))) continue;
      seen.add(sourceIndex(master));
      const bounds = api.boundsLookup?.findMasterBar(master)?.realBounds;
      if (bounds && bounds.w > 0 && bounds.h > 0) rectangles.push({ x: bounds.x, y: bounds.y, w: bounds.w, h: bounds.h });
    }
    rectangles.sort((a, b) => a.y - b.y || a.x - b.x);
    const rows: typeof rectangles = [];
    for (const rectangle of rectangles) {
      const last = rows.at(-1);
      if (last && Math.abs(last.y - rectangle.y) < 1 && Math.abs(last.h - rectangle.h) < 1 && rectangle.x <= last.x + last.w + 1) last.w = Math.max(last.x + last.w, rectangle.x + rectangle.w) - last.x;
      else rows.push({ ...rectangle });
    }
    for (const bounds of rows) {
      const marker = document.createElement('div'); marker.className = 'practice-measure-preview'; marker.setAttribute('aria-hidden', 'true');
      Object.assign(marker.style, { left: `${bounds.x}px`, top: `${bounds.y}px`, width: `${bounds.w}px`, height: `${bounds.h}px` });
      element.append(marker); previewOverlays.push(marker);
    }
  };
  const markMeasure = (index: number) => markRange(index, index);
  const showPreview = (index: number) => {
    api.clearPlaybackRangeHighlight?.();
    const range = preview?.range ?? { start: index, end: index };
    markRange(range.start, range.end); scrollToMeasure(index, Math.max(72, (viewport?.clientHeight ?? 0) * .18));
  };
  const highlightLoop = () => {
    api.clearPlaybackRangeHighlight?.();
    clearPreviewMarkers();
    if (state.loop) {
      if (state.loop.start === state.loop.end) markMeasure(state.loop.start);
      else highlight(state.loop.start, state.loop.end);
    }
  };
  const finishPreview = (restore = true) => {
    if (!preview) return;
    const previous = preview; preview = null; clearPreviewMarkers(); update({ previewing: false }); highlightLoop();
    if (!restore) return;
    if (previous.restoreView) previous.restoreView();
    else if (viewport) viewport.scrollTop = previous.scrollTop;
    if (viewport) viewport.scrollLeft = previous.scrollLeft;
    if (previous.playing) play();
  };
  const seekTick = (requested: number, manual = true, previewPlaying = false) => {
    if (!Number.isFinite(requested) || preview) return;
    const first = state.measures[state.loop?.start ?? 0], last = state.measures[state.loop?.end ?? state.measures.length - 1];
    if (!first || !last) return;
    const tick = requested < first.startTick ? first.startTick : requested >= last.endTick ? last.startTick : requested;
    const measure = measureIndex?.atTick(tick);
    if (!measure) return;
    const { index, startTick } = measure;
    const resume = manual && (pendingSeek?.resume ?? (previewPlaying || (state.playing || playRequested) && !pauseRequested || countInActive));
    const pauseFirst = manual && (awaitingPause || state.playing || playRequested || countInActive);
    if (manual) {
      stopCountIn();
      pendingCountIn = Boolean(state.countIn);
    }
    update({ measure: index, tempo: api.tempoAt(startTick) });
    if (pauseFirst) {
      pendingSeek = { tick: startTick, resume };
      if (!awaitingPause) { awaitingPause = true; api.pause(); }
    } else {
      seekReplyTick = startTick; api.tickPosition = startTick;
      if (resume) start();
    }
    if (state.following) scrollToMeasure(index);
  };
  return {
    getSnapshot: () => state,
    subscribe(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    playPause() { if (!disposed && state.status === 'ready' && !state.timbreLoading && !preview) {
      if (pendingSeek) { pendingSeek.resume = !pendingSeek.resume; pauseRequested = !pendingSeek.resume; if (pauseRequested) pendingCountIn = false; }
      else if ((state.playing || playRequested) && !pauseRequested || countInActive) { cancelFollowScroll(); pauseRequested = true; stopCountIn(); api.pause(); } else start();
    } },
    pause() { if (!disposed) { cancelFollowScroll(); pauseRequested = true; if (pendingSeek) { pendingSeek.resume = false; pendingCountIn = false; } stopCountIn(); if (!awaitingPause) api.pause(); } },
    seek(index) { if (!disposed && state.status === 'ready' && !state.timbreLoading && Number.isInteger(index)) {

      const bounded = Math.max(state.loop?.start ?? 0, Math.min(state.loop?.end ?? state.measures.length - 1, index));
      if (state.measures[bounded]) {
        // Commit directly from the preview without replaying or restoring the old view.
        const resume = preview?.playing ?? false; finishPreview(false);
        seekTick(state.measures[bounded].startTick, true, resume);
      }
    } },
    seekSource(source) {
      const visit = measureIndex?.nearestVisit(source, state.measure, state.loop);
      if (!visit || (state.loop && (visit.index < state.loop.start || visit.index > state.loop.end))) return;
      this.seek(visit.index);
    },
    // Hosts normalize transformed viewport coordinates before crossing this seam.
    seekAt(x, y) {
      if (disposed || state.timbreLoading || preview || state.status !== 'ready' || !Number.isFinite(x) || !Number.isFinite(y)) return;
      const beat = api.boundsLookup?.getBeatAtPos(x, y);
      if (beat && api.tickCache) {
        const master = beat.voice?.bar.masterBar;
        const visit = master && measureIndex?.nearestVisit(sourceIndex(master), state.measure, state.loop);
        seekTick(visit?.startTick ?? api.tickCache.getBeatStart(beat));
        if (!state.following) setFollow(true);
      }
    },
    speed(value) { if (!disposed && Number.isFinite(value)) {
      const speed = Math.max(.5, Math.min(2, Math.round(value * 100) / 100));
      const restart = countInActive;
      cancelFollowScroll(); api.playbackSpeed = speed; update({ speed });
      if (restart) seekTick(state.measures[state.measure].startTick);
    } },
    rhythm(value) {
      if (disposed || state.status !== 'ready' || value.volume !== undefined && !Number.isFinite(value.volume)) return;
      const beatVolume = value.volume === undefined ? state.beatVolume ?? .5 : clamp(value.volume);
      update({ metronome: value.metronome ?? state.metronome, countIn: value.countIn ?? state.countIn, beatVolume });
      api.metronomeVolume = state.metronome ? beatVolume : 0;
      if (!state.countIn) pendingCountIn = false;
      // During count-in keep its volume independent from the sustained metronome.
      api.countInVolume = countInActive ? beatVolume : 0;
    },
    timbre(id, value) {
      if (disposed || state.status !== 'ready' || state.timbreLoading || preview || pendingSeek || countInActive || !isPartTimbre(value) || !state.parts.find(part => part.id === id)?.canChangeTimbre) return;
      const resume = state.playing || playRequested;
      update({ timbreLoading: true });
      void api.changePartTimbre(id, value).then(changed => {
        if (disposed) return;
        if (changed) {
          applyMix(state.parts.map(part => part.id === id ? { ...part, timbre: value } : part));
          if (resume && !pauseRequested) play();
        }
        update({ timbreLoading: false });
      }).catch(error => { update({ timbreLoading: false }); fail(error instanceof Error ? error.message : '无法更换音色，请重新打开乐谱。', 'scorePlaybackFailure'); });
    },
    mix(id, value) {
      if (disposed || state.status !== 'ready' || !api.score?.tracks[id] || value.volume !== undefined && !Number.isFinite(value.volume)) return;
      const parts = state.parts.map(part => part.id === id ? { ...part, ...value, baseVolume: value.volume === undefined || typeof state.focus === 'number' ? part.baseVolume : clamp(value.volume) } : part);
      applyMix(parts, typeof state.focus === 'number' ? state.focus : 'custom', state.otherVolume, typeof state.focus === 'number' && id === state.focus && value.volume !== undefined ? clamp(value.volume) : state.focusVolume);
    },
    focus(id) { if (!disposed && state.status === 'ready' && (id === null || state.parts.some(part => part.id === id))) applyMix(state.parts, id, state.otherVolume, id === null ? undefined : state.parts.find(part => part.id === id)?.baseVolume); },
    focusOther(volume) { if (!disposed && state.status === 'ready' && Number.isFinite(volume)) applyMix(state.parts, state.focus, clamp(volume)); },
    notationScale(value) {
      if (disposed || state.status !== 'ready' || !Number.isFinite(value)) return;
      const notationScale = Math.max(.3, Math.min(1.2, Math.round(value * 100) / 100));
      if (notationScale === state.notationScale) return;
      captureAnchor();
      api.settings.display.scale = notationScale;
      api.updateSettings();
      update({ notationScale });
      api.render();
    },
    lyricSize(value) {
      if (disposed || state.status !== 'ready' || !Number.isFinite(value) || value < lyricSizeRange.min || value > lyricSizeRange.max) return;
      const fonts = api.settings.display.resources.elementFonts;
      const key = alphaTab.NotationElement.EffectLyrics;
      const font = fonts.get(key)!;
      const size = lyricFontSize(Math.round(value * 2) / 2);
      if (font.size === size) return;
      captureAnchor();
      fonts.set(key, font.withSize(size));
      api.updateSettings();
      api.render();
    },
    notationTheme(theme) {
      if (disposed || theme === notationTheme) return;
      notationTheme = theme;
      const resources = api.settings.display.resources;
      for (const key of ['mainGlyphColor', 'secondaryGlyphColor', 'staffLineColor', 'barSeparatorColor', 'scoreInfoColor', 'barNumberColor'] as const) {
        resources[key] = theme === 'inverted' ? new alphaTab.model.Color(230, 230, 230) : originalColors[key];
      }
      captureAnchor(); api.updateSettings();
      if (api.score) api.render();
    },
    solfege(visible, part, mode = state.solfegeMode, { format = state.solfegeFormat, coverage = state.solfegeCoverage } = {}) {
      if (disposed || typeof part === 'number' && !state.parts.some(item => item.id === part)) return;
      const nextPart = part === undefined ? state.solfegePart : part;
      if (visible === state.solfege && nextPart === state.solfegePart && mode === state.solfegeMode
        && format === state.solfegeFormat && coverage === state.solfegeCoverage) return;
      if (visible && !solfegeObserver) {
        // AlphaTab remounts cached SVG nodes without another partial render event.
        solfegeObserver = new MutationObserver(records => {
          if (records.some(record => [...record.addedNodes].some(node =>
            node instanceof Element && (node.matches(notationSurface) || node.querySelector(notationSurface))))) syncSolfegeSurfaces();
        });
        solfegeObserver.observe(element, { childList: true, subtree: true });
      }
      resetSolfege();
      update({ solfege: visible, solfegePart: nextPart, solfegeMode: mode, solfegeFormat: format, solfegeCoverage: coverage });
      renderDegrees();
    },
    follow() { if (!disposed) setFollow(true); },
    suspendFollow() { if (!disposed && state.following) setFollow(false); },
    previewMeasure(index, range) {
      if (disposed || state.timbreLoading || state.status !== 'ready') return;
      if (index === null) { finishPreview(); return; }
      if (!state.measures[index] || range && (range.end < range.start || !state.measures[range.start] || !state.measures[range.end])) return;
      if (!preview) {
        const wasPlaying = state.playing || countInActive; stopCountIn();
        preview = { playing: wasPlaying, scrollTop: viewport?.scrollTop ?? 0, scrollLeft: viewport?.scrollLeft ?? 0, restoreView: api.isCollection ? api.captureView() : undefined, index, range: range ?? { start: index, end: index } };
        update({ previewing: true });
        api.pause();
      }
      preview.index = index; preview.range = range ?? { start: index, end: index };
      showPreview(index);
    },
    loop(start, end) {
      if (disposed || state.timbreLoading || state.status !== 'ready') return;
      if (start === undefined) {
        const previous = state.loop ?? inactiveLoop;
        start = previous?.start ?? 0;
        end = previous?.end ?? state.measures.length - 1;
      }
      if (start !== null && (end === undefined || end < start || !state.measures[start] || !state.measures[end])) return;
      const resume = preview?.playing ?? false; preview = null; clearPreviewMarkers(); update({ previewing: false });
      if (start === null) {
        inactiveLoop = state.loop ?? inactiveLoop;
        api.isLooping = false; api.playbackRange = null; update({ loop: null });
      } else {
        inactiveLoop = null;
        api.playbackRange = { startTick: state.measures[start].startTick, endTick: state.measures[end!].endTick };
        api.isLooping = true; update({ loop: { start, end: end! } }); seekTick(state.measures[start].startTick, false);
      }
      highlightLoop(); if (resume) play();
    },
    dispose() {
      if (disposed) return; cancelFollowScroll(); stopCountIn(); disposed = true; clearTimeout(deadline); worker?.terminate(); notationObserver?.disconnect(); solfegeObserver?.disconnect(); element.removeEventListener('alphaTab.midiFileLoaded', ready); listeners.clear(); degreeOverlay?.element.remove(); clearPreviewMarkers();
      viewport?.ownerDocument?.removeEventListener('visibilitychange', visibilityChanged); viewport?.removeEventListener('samepage:notation-clearance', ensureSystemVisible); viewport?.removeEventListener('wheel', intent); viewport?.removeEventListener('touchmove', intent); viewport?.removeEventListener('pointerdown', pointerDown); viewport?.removeEventListener('pointermove', pointerMove);
      viewport?.removeEventListener('keydown', keyDown);
      viewport?.removeEventListener('pointerup', pointerUp); viewport?.removeEventListener('pointercancel', pointerUp); viewport?.removeEventListener('scroll', scroll); api.destroy(); audioSession.release();
    },
  };
}
