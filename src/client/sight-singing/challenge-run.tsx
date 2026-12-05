import { playbackAudioSession } from '@same-page/player/playback-audio-session';
import { Headphones, Mic, RotateCcw, SlidersHorizontal, Square, UsersRound, X, createLucideIcon } from 'lucide-react';
import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { useMessages } from '../../i18n';
import type { SightSingingResultSubmission } from '../../shared/sight-singing-results';
import { PlaybackAudioHint } from '../playback/playback-audio-hint';
import { PracticeReviewPlay } from '../playback/practice-review-play';
import { holdUpdate } from '../updates/update-safety';
import { beginCapture, playNote, playSustainedTonic, type CaptureError } from './challenge-audio';
import { LatencyControls } from './challenge-latency-setting';
import { ChallengeNotation, type NotationNoteHit } from './challenge-notation';
import { ChallengeAudioToggle, ChallengePartControl, ChallengeSpeedControl, type ChallengeSpeed } from './challenge-setup-controls';
import { useSightSingingScoreFormat } from './format-score';
import { PitchGraph } from './pitch-graph';
import { melodyAtSpeed, otherPartsPlayback, playbackNotesAtSpeed, targetPitches, voicePlayback, type MelodyScore } from './melody';
import { pitchName, type PitchFrame } from './pitch-feedback';
import { ScoreBadges } from './score-badge';
import { reviewSingingPart, type SingingLine, type SingingPart } from './singing-part';
import { useChallengeAnswer } from './use-challenge-answer';
import type { ChallengeMix } from './use-challenge-mix';

const emptyFrames: PitchFrame[] = [];
const audioHintKey = 'same-page:sight-singing-audio-hint';
let audioHintShown = false;

function claimAudioHint() {
  if (audioHintShown) return false;
  audioHintShown = true;
  try {
    if (sessionStorage.getItem(audioHintKey)) return false;
    sessionStorage.setItem(audioHintKey, '1');
  } catch { /* The in-memory guard still covers navigation within this document. */ }
  return true;
}

const TuningFork = createLucideIcon('TuningFork', [['path', { d: 'M7 3v8a5 5 0 0 0 10 0V3M12 16v5', key: 'fork' }]]);
export type ChallengeResult = { finish: () => void };
type RunState = { phase: 'idle' | 'permission' }
  | { phase: 'count'; count: number }
  | { phase: 'sing'; frame: PitchFrame; frames: PitchFrame[] }
  | { phase: 'result'; id: string; frames: PitchFrame[]; captureLatency: number; recording: Blob };

export function ChallengeRun({ document, selected, parts, selectPart, questionVersion, pitchTraceEnabled, showSolfege, mix, onScored, onAudioBusy, measuring, onMeasure, onLatency, ref }: {
  document: MelodyScore; selected: SingingPart; parts: SingingPart[];
  selectPart: (id: string) => void; questionVersion: number;
  pitchTraceEnabled: boolean; showSolfege: boolean; mix: ChallengeMix; onAudioBusy: (busy: boolean) => void; measuring: boolean;
  onMeasure: (busy: boolean) => void; onLatency: (value: number) => void; onScored: (take: SightSingingResultSubmission) => void; ref: Ref<ChallengeResult>;
}) {
  const t = useMessages('practice');
  const formatScore = useSightSingingScoreFormat();
  const [speed, setSpeed] = useState<ChallengeSpeed>(1);
  const lines = useMemo(() => {
    const atSpeed = ({ voice, melody }: SingingLine) => ({
      voice, melody: melodyAtSpeed(melody, speed),
      answer: playbackNotesAtSpeed(voicePlayback(document, voice, melody, 'answer') ?? [], speed),
    });
    const [first, ...rest] = selected.lines;
    return [atSpeed(first), ...rest.map(atSpeed)] as const;
  }, [document, selected.lines, speed]);
  const preview = lines[0];
  const guides = useMemo(() => lines.flatMap(line => line.melody.notes).sort((a, b) => a.start - b.start), [lines]);
  const [drone, setDrone] = useState(false);
  const [backing, setBacking] = useState(false);
  const playback = useMemo(() => {
    const { voice, melody } = selected.lines[0];
    const { otherParts, unavailable } = otherPartsPlayback(document, voice, melody, true);
    return { unavailable, otherParts: otherParts.map(notes => playbackNotesAtSpeed(notes, speed)) };
  }, [document, selected.lines, speed]);
  const accompaniment = backing && !playback.unavailable ? playback.otherParts : [];
  const [state, setState] = useState<RunState>({ phase: 'idle' });
  const [headphoneHint, setHeadphoneHint] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [replayTime, setReplayTime] = useState(0);
  const [latencyDraft, setLatencyDraft] = useState<number | null>(null);
  const adjusting = latencyDraft !== null;
  const latencyTitle = useId();
  const latencyStatus = useId();
  const latencyTrigger = useRef<HTMLButtonElement>(null);
  const replayControl = useRef<HTMLButtonElement>(null);
  const beforeAlignment = useRef(0);
  const latencyHeading = useRef<HTMLHeadingElement>(null);
  const wasAdjusting = useRef(false);
  useLayoutEffect(() => {
    if (adjusting && !wasAdjusting.current) latencyHeading.current?.focus({ preventScroll: true });
    else if (!adjusting && wasAdjusting.current) (playing ? replayControl : latencyTrigger).current?.focus({ preventScroll: true });
    wasAdjusting.current = adjusting;
  }, [adjusting, playing]);
  const [error, setError] = useState<CaptureError | null>(null);
  const [audioHint, setAudioHint] = useState(false);
  const [audioSession] = useState(() => playbackAudioSession());
  const showAudioHint = useCallback((advice: string | undefined) => {
    if (advice && claimAudioHint()) setAudioHint(true);
  }, []);
  const [followRun, setFollowRun] = useState(0);
  const [attemptReset, setAttemptReset] = useState(0);
  const [pitchSpan, setPitchSpan] = useState(3);
  const [pitchRangeZoom, setPitchRangeZoom] = useState(0);
  const run = useRef<{ stop: () => void; setMix?: (mix: Pick<ChallengeMix, 'backing' | 'tonic' | 'metronome'>) => void } | null>(null);
  const tonicPreview = useRef<ReturnType<typeof playSustainedTonic> | null>(null);
  const replay = useRef<HTMLAudioElement>(null);
  const take = state.phase === 'result' ? state : undefined;
  const latency = latencyDraft ?? mix.latency;
  const corrected = useMemo(() => take ? reviewSingingPart(lines, take.frames, (latency - take.captureLatency) / 1000) : undefined,
    [take, latency, lines]);
  const { voice, melody, answer: answerNotes } = corrected?.line ?? preview;
  const pendingMatch = !corrected && lines.length > 1;
  const { answer, retryAnswer } = useChallengeAnswer(take?.recording, corrected?.review, answerNotes, mix, melody.duration, latency);
  const recording = state.phase === 'permission' || state.phase === 'count' || state.phase === 'sing';
  const audioBusy = recording || playing || drone;
  useEffect(() => { onAudioBusy(audioBusy); return () => onAudioBusy(false); }, [audioBusy, onAudioBusy]);
  const release = useCallback(() => {
    const active = run.current;
    run.current = null;
    active?.stop();
    replay.current?.pause();
    if (!tonicPreview.current) audioSession.release();
  }, [audioSession]);
  const attachReplay = useCallback((audio: HTMLAudioElement | null) => {
    replay.current = audio;
    if (!audio) return;
    return () => {
      if (!audio.paused) {
        audio.pause();
        setPlaying(false);
        setReplayTime(audio.currentTime);
      }
      audioSession.release();
      replay.current = null;
    };
  }, [audioSession]);
  const stopTonic = useCallback(() => {
    const preview = tonicPreview.current;
    tonicPreview.current = null;
    preview?.stop();
    if (preview && !run.current) audioSession.release();
  }, [audioSession]);
  const discard = useCallback((keepTonic = false) => {
    release();
    if (!keepTonic) stopTonic();
  }, [release, stopTonic]);
  useEffect(() => {
    const interrupt = () => {
      if (window.document.visibilityState !== 'hidden') return;
      release();
      stopTonic();
      setDrone(false);
      setHeadphoneHint(false);
      setState(current => current.phase === 'permission' || current.phase === 'count' || current.phase === 'sing' ? { phase: 'idle' } : current);
    };
    const pageHide = () => { discard(); setDrone(false); setHeadphoneHint(false); setLatencyDraft(null); setState({ phase: 'idle' }); };
    window.document.addEventListener('visibilitychange', interrupt);
    window.addEventListener('pagehide', pageHide);
    return () => {
      window.document.removeEventListener('visibilitychange', interrupt);
      window.removeEventListener('pagehide', pageHide);
      discard();
    };
  }, [discard, release, stopTonic]);

  useEffect(() => { tonicPreview.current?.setPitch(melody.tonic); }, [melody.tonic]);
  const { backing: backingVolume, tonic: tonicVolume, metronome } = mix;
  useEffect(() => {
    tonicPreview.current?.setVolume(tonicVolume);
    run.current?.setMix?.({ backing: backingVolume, tonic: tonicVolume, metronome });
  }, [backingVolume, tonicVolume, metronome]);

  useEffect(() => {
    if (!playing || state.phase !== 'result') return;
    let frame = 0, last = -1;
    const follow = () => {
      const audio = replay.current;
      if (!audio || audio.paused) return;
      if (Math.abs(audio.currentTime - last) >= .02) {
        last = audio.currentTime;
        setReplayTime(last);
      }
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [playing, state.phase]);

  const finish = () => {
    if (!take) return;
    // Leaving without finishing an adjustment submits the last applied score.
    const result = latency === mix.latency ? corrected : reviewSingingPart(lines, take.frames, (mix.latency - take.captureLatency) / 1000);
    if (!result) return;
    const { score, badge, line: { voice } } = result;
    if (score.percent === null) return;
    // Publication keeps the matched line's existing identity and filter label.
    const voiceName = voice.multiple ? t('sight.voiceDetail', { name: selected.label, staff: voice.staff + 1, voice: voice.voice + 1 }) : selected.label;
    onScored({ id: take.id, score: score.percent, speed, perfect: score.perfect, writtenOctave: score.writtenOctave, badge,
      version: questionVersion, voiceId: voice.id, voiceName });
  };
  useImperativeHandle(ref, () => ({ finish }));

  const toggleTonic = () => {
    if (tonicPreview.current) {
      stopTonic();
      setDrone(false);
      return;
    }
    setError(null);
    const advice = audioSession.request();
    try {
      const preview = playSustainedTonic(melody.tonic, tonicVolume, () => {
        if (tonicPreview.current !== preview) return;
        stopTonic();
        setDrone(false);
        setError('audioFailure');
      });
      tonicPreview.current = preview;
      setDrone(true);
      setHeadphoneHint(true);
      showAudioHint(advice);
    } catch {
      if (!run.current) audioSession.release();
      setError('audioFailure');
    }
  };

  const start = () => {
    const captureLatency = mix.latency;
    // Transfer the audible oscillator to the capture session without restarting it.
    const preview = tonicPreview.current;
    discard(true);
    tonicPreview.current = null;
    setPlaying(false); setReplayTime(0); setError(null); setHeadphoneHint(false);
    setFollowRun(value => value + 1);
    // Declare simultaneous output and capture before the gesture starts Web Audio and getUserMedia.
    const advice = audioSession.request('play-and-record');
    setState({ phase: 'permission' });
    const takeId = crypto.randomUUID();
    const releaseUpdate = holdUpdate();
    let paint = 0;
    let latest: Extract<RunState, { phase: 'sing' }>;
    const capture = beginCapture(melody, {
      onCount: count => {
        if (count === melody.beats) showAudioHint(advice);
        setState({ phase: 'count', count });
      },
      onFrame: (frame, frames) => {
        latest = { phase: 'sing', frame, frames };
        if (!paint) paint = requestAnimationFrame(() => {
          paint = 0;
          setState(latest);
        });
      },
      onComplete: (frames, recording) => {
        release();
        setDrone(false);
        setState({ phase: 'result', id: takeId, frames, captureLatency, recording });
      },
      onError: reason => { releaseUpdate(); discard(); setDrone(false); setError(reason); setState({ phase: 'idle' }); },
    }, accompaniment, mix, captureLatency, preview?.context);
    run.current = {
      stop: () => { cancelAnimationFrame(paint); capture.stop(); releaseUpdate(); },
      setMix: next => { capture.setMix(next); preview?.setVolume(next.tonic); },
    };
  };
  const reset = () => {
    discard(); setDrone(false); setPlaying(false); setReplayTime(0); setError(null); setHeadphoneHint(false);
    setLatencyDraft(null);
    setAttemptReset(value => value + 1);
    setState({ phase: 'idle' });
  };
  const pauseForAlignment = () => {
    const audio = replay.current;
    if (!audio || audio.paused) return;
    audio.pause();
    setPlaying(false);
    setReplayTime(audio.currentTime);
  };
  const seek = useCallback((time: number) => {
    const audio = replay.current;
    if (!audio) return;
    audio.currentTime = time;
    setReplayTime(time);
  }, []);
  const cancelAlignment = () => {
    pauseForAlignment();
    seek(beforeAlignment.current);
    setReplayTime(beforeAlignment.current);
    setLatencyDraft(null);
  };
  const playFrom = useCallback((time?: number) => {
    const audio = replay.current;
    if (!audio) return;
    setError(null);
    if (time !== undefined) seek(time);
    else if (audio.ended) seek(0);
    setFollowRun(value => value + 1);
    const advice = audioSession.request();
    void audio.play().then(() => {
      if (replay.current === audio && !audio.paused) showAudioHint(advice);
    }).catch((reason: unknown) => {
      if (replay.current !== audio || reason instanceof DOMException && reason.name === 'AbortError') return;
      if (audio.paused) audioSession.release();
      setError('audioFailure');
    });
  }, [audioSession, seek, showAudioHint]);

  const position = state.phase === 'sing' ? state.frame.time : state.phase === 'result' ? replayTime : 0;
  const inLeadIn = state.phase === 'sing' && position < melody.leadIn;
  const measure = melody.measures.find(bar => position < bar.end) ?? melody.measures[melody.measures.length - 1];
  const target = !pendingMatch && melody.notes.find(note => note.start <= position && position < note.end);
  const review = corrected?.review;
  const displayFrames = corrected?.frames ?? (state.phase === 'sing' ? state.frames : undefined);
  const feedback = useMemo(() => review?.flatMap(row => row.note.beatIndex === undefined ? [] : [{
    bar: row.note.bar, beatIndex: row.note.beatIndex, visit: row.note.visit, status: row.status, midi: row.target ?? undefined, cents: row.cents,
  }]), [review]);

  const playMeasure = useCallback((index: number) => {
    const visit = measure.visit;
    const bar = melody.measures.filter(candidate => candidate.bar === index).reduce<(typeof melody.measures)[number] | undefined>(
      (closest, candidate) => !closest || Math.abs(candidate.visit - visit) < Math.abs(closest.visit - visit) ? candidate : closest, undefined);
    if (bar) playFrom(bar.start);
  }, [measure.visit, melody, playFrom]);
  const selectNote = useCallback((hit: NotationNoteHit) => {
    if (measuring) return;
    if (state.phase === 'result') { playMeasure(hit.bar); return; }
    if (state.phase !== 'idle') return;
    release(); setError(null);
    const advice = audioSession.request();
    try {
      const stop = playNote(hit.midi, failed => {
        run.current = null;
        if (!tonicPreview.current) audioSession.release();
        if (failed) setError('audioFailure');
      });
      run.current = { stop };
      showAudioHint(advice);
    } catch {
      if (!tonicPreview.current) audioSession.release();
      setError('audioFailure');
    }
  }, [audioSession, measuring, playMeasure, release, showAudioHint, state.phase]);

  const bpm = melody.tempoMarks.reduce((tempo, mark) => mark.start <= position ? mark.bpm : tempo, melody.tempo.bpm * speed);
  const cropped = melody.measures.some(bar => bar.clip);
  const positioned = state.phase === 'count' && !cropped || state.phase === 'sing' || state.phase === 'result' && (playing || replayTime > 0);
  const canTap = !measuring && (state.phase === 'idle' || (state.phase === 'result' && answer.status === 'ready'));

  return <div className="challenge-run" data-phase={state.phase} data-adjusting={adjusting || undefined} data-replaying={playing}>
    <ChallengeNotation score={document.score} voice={voice} partView={pendingMatch ? 'unmatched' : 'part'} melody={melody} measure={measure} elapsed={position}
      positioned={positioned} followRun={followRun} attemptReset={attemptReset} bpm={Number(bpm.toFixed(1))} feedback={feedback}
      showSolfege={showSolfege}
      onNote={canTap ? hit => {
        const inside = !cropped || parts.some(part => part.lines.some(({ voice: line, melody: phrase }) =>
          line.track === hit.track && line.staff === hit.staff && line.voice === hit.voice &&
          phrase.staffBeats.some(beat => beat.bar === hit.bar && beat.beatIndex === hit.beatIndex && beat.pitches.includes(hit.midi))));
        if (inside) selectNote(hit);
      } : undefined} onMeasure={state.phase === 'result' && canTap ? playMeasure : undefined}
      pitchFrames={pendingMatch ? undefined : displayFrames}
      traceMode={state.phase === 'sing' ? 'recording' : playing ? 'replaying' : undefined}
      traceThrough={state.phase === 'sing' || state.phase === 'result' ? position : undefined} />

    {pitchTraceEnabled && <PitchGraph key={pendingMatch ? `part:${selected.id}` : voice.id} melody={melody} guideNotes={pendingMatch ? guides : undefined}
      visits={document.visits} measure={measure} attemptReset={attemptReset}
      measureSpan={pitchSpan} onMeasureSpanChange={setPitchSpan} rangeZoom={pitchRangeZoom} onRangeZoomChange={setPitchRangeZoom}
      frames={displayFrames ?? emptyFrames} elapsed={position}
      following={recording || playing} singing={state.phase === 'sing'} reviewing={state.phase === 'result'}
      activeTarget={target ? targetPitches(target).map(pitchName).join(' / ') : undefined} />}

    {error && <p className="challenge-error" role="alert">{t(`sight.${error}`)}</p>}
    <div className="challenge-audio-notice">
      <PlaybackAudioHint session={audioSession} message={audioHint ? t('audioHint') : undefined} />
    </div>
    {state.phase === 'idle' && <div className="challenge-controls challenge-setup">
      {headphoneHint && (drone || accompaniment.length > 0) && <div className="challenge-headphones">
        <span role="status"><Headphones size={17} aria-hidden="true" />{t('sight.audioGuidance')}</span>
        <button type="button" className="text-button" aria-label={t('sight.dismissAudioHint')} onClick={() => setHeadphoneHint(false)}>
          <X size={17} aria-hidden="true" />
        </button>
      </div>}
      <div className="challenge-practice-controls">
        <ChallengePartControl label={t('sight.singVoice')} value={selected.id} options={parts}
          onChange={id => { release(); selectPart(id); }} />
        <ChallengeSpeedControl speed={speed} onChange={setSpeed} />
        <ChallengeAudioToggle icon={TuningFork} label={t('sight.sustainedTonic')} pressed={drone}
          disabled={measuring} onClick={toggleTonic} />
        <ChallengeAudioToggle icon={UsersRound} label={t('sight.ensembleBacking')} pressed={accompaniment.length > 0}
          disabled={playback.unavailable || playback.otherParts.length === 0} onClick={() => {
            setBacking(!backing); if (!backing) setHeadphoneHint(true);
          }} />
      </div>
      {playback.unavailable && <small>{t('sight.backingUnavailable')}</small>}
      <button className="primary-button challenge-start" type="button" disabled={measuring} onClick={start}><Mic size={18} aria-hidden="true" />{t('sight.start')}</button>
    </div>}

    {recording && <div className="challenge-controls challenge-transport">
      <div className={state.phase === 'sing' ? 'visually-hidden' : 'challenge-stage'} role="status">
        {state.phase === 'count' ? t('sight.count', { count: state.count }) : state.phase === 'permission' ? t('sight.waitingMicrophone')
          : inLeadIn ? t('sight.leadIn') : null}
        {state.phase === 'count' && <div className="challenge-count" aria-hidden="true">
          {Array.from({ length: melody.beats }, (_, index) => <span key={index} data-passed={index <= melody.beats - state.count} />)}
        </div>}
      </div>
      {state.phase !== 'count' && <button className="secondary-button challenge-stop" type="button" onClick={reset}>
        <Square size={15} aria-hidden="true" />{t('sight.stop')}
      </button>}
    </div>}

    {state.phase === 'result' && corrected && <section className="challenge-controls challenge-result" aria-label={t('sight.review')}
      onKeyDown={event => {
        if (adjusting && event.key === 'Escape' && !event.defaultPrevented) cancelAlignment();
      }}>
      {answer.status === 'ready' && <audio ref={attachReplay} src={answer.url} preload="auto"
        onLoadedMetadata={event => { if (replayTime > 0) event.currentTarget.currentTime = replayTime; }}
        onPlay={() => setPlaying(true)} onPause={event => {
          if (!event.currentTarget.paused) return;
          audioSession.release(); setPlaying(false); setReplayTime(event.currentTarget.currentTime);
        }}
        onTimeUpdate={event => setReplayTime(event.currentTarget.currentTime)}
        onEnded={() => { audioSession.release(); setPlaying(false); }}
        onError={() => { audioSession.release(); setError('audioFailure'); }} />}
      <div className="practice-review-panel challenge-result-dock">
        <div className="practice-review-summary">
          <div className="challenge-score">
            <strong>{corrected.score.percent === null ? t('sight.takeComplete') : t('sight.intonationScore', { score: formatScore(corrected.score.percent) })}</strong>
            <ScoreBadges badge={corrected.badge} perfect={corrected.score.perfect} writtenOctave={corrected.score.writtenOctave} size={22} />
            {corrected.score.total > 0 && !corrected.score.perfect && <span>{t('sight.matchedNotes', { matched: corrected.score.matched, total: corrected.score.total })}</span>}
          </div>
          {!adjusting && <button ref={latencyTrigger} className="practice-delay-trigger challenge-latency-trigger" type="button"
            aria-labelledby={`${latencyStatus}-label`} aria-describedby={mix.latency ? latencyStatus : undefined}
            onClick={() => {
              beforeAlignment.current = replay.current?.currentTime ?? replayTime;
              setLatencyDraft(mix.latency);
            }}><SlidersHorizontal size={15} aria-hidden="true" /><span>
              <span id={`${latencyStatus}-label`}>{t('sight.latency.problem')}</span>
              {mix.latency !== 0 && <small id={latencyStatus} className="practice-delay-status">
                {t(mix.latency > 0 ? 'sight.latency.ahead' : 'sight.latency.behind', { ms: Math.abs(mix.latency) })}
              </small>}
            </span></button>}
        </div>
        {adjusting && <div className="challenge-result-adjustment" role="group" aria-labelledby={latencyTitle}>
          <div className="challenge-latency-heading">
            <h2 id={latencyTitle} tabIndex={-1} ref={latencyHeading}>{t('sight.latency.adjust')}</h2>
            <button type="button" className="icon-button" aria-label={t('cancel')} onClick={cancelAlignment}><X size={18} aria-hidden="true" /></button>
          </div>
          <LatencyControls value={latency} showDirection audioBusy={audioBusy || measuring} replaying={playing} onMeasure={onMeasure} onChange={value => {
            pauseForAlignment();
            setLatencyDraft(value);
          }} />
        </div>}
        <div className="practice-review-actions">
          <PracticeReviewPlay ref={replayControl} playing={playing} secondary={adjusting} disabled={measuring || answer.status === 'preparing'}
            preparing={answer.status === 'preparing'} onClick={() => {
            if (answer.status === 'failed') retryAnswer();
            else if (playing) replay.current?.pause();
            else playFrom();
          }} />
          {adjusting ? <button className="primary-button challenge-stop" type="button" disabled={measuring} onClick={() => {
            onLatency(latency);
            setLatencyDraft(null);
          }}>{t('sight.latency.done')}</button>
            : <button className="secondary-button challenge-stop" type="button" onClick={() => { finish(); reset(); }}>
              <RotateCcw size={17} aria-hidden="true" />{t('sight.retry')}
            </button>}
        </div>
      </div>
    </section>}

  </div>;
}
