import { playbackAudioSession } from '@same-page/player/playback-audio-session';
import { Headphones, Mic, Square, UsersRound, X, createLucideIcon } from 'lucide-react';
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { useMessages } from '../../i18n';
import { sightSingingResultSubmissionSchema, type SightSingingResultSubmission } from '../../shared/sight-singing-results';
import { PlaybackAudioHint } from '../playback/playback-audio-hint';
import type { PracticeDelayMode } from '../playback/practice-delay-controls';
import { PracticeAdjustmentHeader, PracticeResultSheet, PracticeReviewActions, type PracticeBoard } from '../playback/practice-result';
import { usePracticeResult } from '../playback/use-practice-result';
import { holdUpdate } from '../updates/update-safety';
import { beginCapture, playAnswerClip, playNote, playSustainedTonic, type CaptureError } from './challenge-audio';
import { LatencyControls } from './challenge-latency-setting';
import { ChallengeNotation, type NotationNoteHit } from './challenge-notation';
import { ChallengeAudioToggle, ChallengePartControl, ChallengeSpeedControl, type ChallengeSpeed } from './challenge-setup-controls';
import { useSightSingingScoreFormat } from './format-score';
import { PitchGraph } from './pitch-graph';
import { melodyAtSpeed, otherPartsPlayback, playbackNotesAtSpeed, targetPitches, voicePlayback, type MelodyScore } from './melody';
import { pitchName, type PitchFrame } from './pitch-feedback';
import type { PracticeResultSaveStatus } from './result-publication';
import { ScoreBadges } from './score-badge';
import { reviewSingingPart, type SingingLine, type SingingPart } from './singing-part';
import type { SingingAlignment } from './take-alignment';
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
type RunState = { phase: 'idle' | 'permission' | 'align' }
  | { phase: 'count'; count: number }
  | { phase: 'sing'; frame: PitchFrame; frames: PitchFrame[] }
  | { phase: 'result'; id: string; frames: PitchFrame[]; captureLatency: number; recording: Blob;
    latency: number; review: ReturnType<typeof reviewSingingPart>; autoDelay?: number; sampleStep?: number };

export function ChallengeRun({ document, selected, parts, selectPart, questionVersion, pitchTraceEnabled, showSolfege,
  mix, onScored, board, onAudioBusy, measuring, onMeasure, onLatency, onDelayMode, panelOpen, ref }: {
  document: MelodyScore; selected: SingingPart; parts: SingingPart[];
  selectPart: (id: string) => void; questionVersion: number;
  pitchTraceEnabled: boolean; showSolfege: boolean; mix: ChallengeMix; onAudioBusy: (busy: boolean) => void; measuring: boolean;
  onMeasure: (busy: boolean) => void; onLatency: (delay: number) => void;
  onDelayMode: (mode: PracticeDelayMode) => void; panelOpen: boolean;
  onScored: (take: SightSingingResultSubmission) => Promise<PracticeResultSaveStatus | undefined>;
  board?: PracticeBoard; ref: Ref<ChallengeResult>;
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
  const [answerPlaying, setAnswerPlaying] = useState(false);
  const [replayTime, setReplayTime] = useState(0);
  const [latencyDraft, setLatencyDraft] = useState<number | null>(null);
  const result = usePracticeResult(panelOpen);
  const { adjusting, reset: resetResult } = result;
  const beforeAlignment = useRef(0);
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
  const answerRun = useRef<(() => void) | null>(null);
  const recordedPosition = useRef(0);
  const replayRequest = useRef(0);
  const submitted = useRef<string>(null);
  const [submission, setSubmission] = useState<{ id: string; status: 'saving' | PracticeResultSaveStatus }>();
  const take = state.phase === 'result' ? state : undefined;
  const latency = latencyDraft ?? take?.latency ?? mix.latency;
  const corrected = useMemo(() => take && (latency === take.latency ? take.review :
    reviewSingingPart(lines, take.frames, (latency - take.captureLatency) / 1000, take.sampleStep)),
    [take, latency, lines]);
  const { voice, melody, answer: answerNotes } = corrected?.line ?? preview;
  const pendingMatch = !corrected && lines.length > 1;
  const { answer, retryAnswer } = useChallengeAnswer(take?.recording, corrected?.review, answerNotes, mix, melody.duration, latency);
  const recording = state.phase === 'permission' || state.phase === 'count' || state.phase === 'sing';
  const audioBusy = recording || state.phase === 'align' || playing || answerPlaying || drone;
  useEffect(() => { onAudioBusy(audioBusy); return () => onAudioBusy(false); }, [audioBusy, onAudioBusy]);
  const stopAnswer = useCallback(() => {
    if (!answerRun.current) return;
    answerRun.current();
    answerRun.current = null;
    setAnswerPlaying(false);
    audioSession.release();
  }, [audioSession]);
  useEffect(() => { stopAnswer(); }, [mix.voice, mix.answer, latency, stopAnswer]);
  const release = useCallback(() => {
    stopAnswer();
    const active = run.current;
    run.current = null;
    active?.stop();
    replay.current?.pause();
    if (!tonicPreview.current) audioSession.release();
  }, [audioSession, stopAnswer]);
  const attachReplay = useCallback((audio: HTMLAudioElement | null) => {
    replay.current = audio;
    if (!audio) return;
    return () => {
      if (!audio.paused) {
        audio.pause();
        setPlaying(false);
        recordedPosition.current = audio.currentTime;
        if (!answerRun.current) setReplayTime(audio.currentTime);
      }
      if (!answerRun.current) audioSession.release();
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
      setState(current => current.phase === 'permission' || current.phase === 'count' || current.phase === 'sing' || current.phase === 'align' ? { phase: 'idle' } : current);
    };
    const pageHide = () => { discard(); setDrone(false); setHeadphoneHint(false); setLatencyDraft(null); resetResult(); setState({ phase: 'idle' }); };
    window.document.addEventListener('visibilitychange', interrupt);
    window.addEventListener('pagehide', pageHide);
    return () => {
      window.document.removeEventListener('visibilitychange', interrupt);
      window.removeEventListener('pagehide', pageHide);
      discard();
    };
  }, [discard, release, resetResult, stopTonic]);

  useEffect(() => { tonicPreview.current?.setPitch(melody.tonic); }, [melody.tonic]);
  const { backing: backingVolume, tonic: tonicVolume, metronome } = mix;
  const updateReplayPosition = useCallback((audio: HTMLAudioElement) => {
    if (audio.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || audio.seeking) return;
    recordedPosition.current = audio.currentTime;
    if (!answerRun.current) setReplayTime(audio.currentTime);
  }, []);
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
      if (audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !audio.seeking && Math.abs(audio.currentTime - last) >= .02) {
        last = audio.currentTime;
        updateReplayPosition(audio);
      }
      frame = requestAnimationFrame(follow);
    };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [playing, state.phase, updateReplayPosition]);

  const attempt = useMemo((): SightSingingResultSubmission | undefined => {
    if (!take) return undefined;
    // Both the preview and the save use the last applied alignment.
    const { score, badge, line: { voice } } = take.review;
    if (score.percent === null) return undefined;
    const voiceName = voice.multiple ? t('sight.voiceDetail', { name: selected.label, staff: voice.staff + 1, voice: voice.voice + 1 }) : selected.label;
    return { id: take.id, score: score.percent, speed, perfect: score.perfect, writtenOctave: score.writtenOctave, badge,
      version: questionVersion, voiceId: voice.id, voiceName };
  }, [take, questionVersion, selected.label, speed, t]);
  const finish = () => {
    if (!attempt || submitted.current === attempt.id) return;
    const { id } = attempt;
    submitted.current = id;
    setSubmission({ id, status: 'saving' });
    void onScored(attempt).then(status => {
      setSubmission(current => current?.id === id ? { id, status: status ?? 'unconfirmed' } : current);
    });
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
    recordedPosition.current = 0;
    setPlaying(false); setReplayTime(0); setError(null); setHeadphoneHint(false);
    setFollowRun(value => value + 1);
    // Declare simultaneous output and capture before the gesture starts Web Audio and getUserMedia.
    const advice = audioSession.request('play-and-record');
    setState({ phase: 'permission' });
    const takeId = crypto.randomUUID();
    const releaseUpdate = holdUpdate();
    let paint = 0;
    let latest: Extract<RunState, { phase: 'sing' }>;
    let analysis: Worker | undefined;
    if (mix.delayMode === 'auto') {
      try {
        // Load the scorer while recording, including if the connection drops during the take.
        const worker = new Worker(new URL('./take-alignment.worker.ts', import.meta.url), { type: 'module' });
        worker.onerror = () => { worker.terminate(); analysis = undefined; };
        analysis = worker;
      } catch { /* The preset still gives a usable review without a worker. */ }
    }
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
        const worker = analysis;
        analysis = undefined;
        release();
        setDrone(false);
        const complete = (alignment: SingingAlignment | null) => {
          if (alignment) onLatency(alignment.delay);
          setState({ phase: 'result', id: takeId, frames, captureLatency, recording,
            latency: alignment?.delay ?? captureLatency, review: alignment?.review ?? reviewSingingPart(lines, frames, 0),
            autoDelay: alignment?.delay, sampleStep: alignment?.sampleStep });
          result.complete();
        };
        if (!worker) { complete(null); return; }
        setState({ phase: 'align' });
        const alignmentRun = { stop: () => worker.terminate() };
        run.current = alignmentRun;
        const receive = (alignment: SingingAlignment | null) => {
          if (run.current !== alignmentRun) return;
          release();
          complete(alignment);
        };
        worker.onmessage = ({ data }: MessageEvent<SingingAlignment | null>) => receive(data);
        worker.onerror = () => receive(null);
        worker.onmessageerror = () => receive(null);
        try {
          worker.postMessage([lines, frames, captureLatency]);
        } catch {
          receive(null);
        }
      },
      onError: reason => { releaseUpdate(); discard(); setDrone(false); setError(reason); setState({ phase: 'idle' }); },
    }, accompaniment, mix, captureLatency, preview?.context);
    run.current = {
      stop: () => { cancelAnimationFrame(paint); capture.stop(); analysis?.terminate(); releaseUpdate(); },
      setMix: next => { capture.setMix(next); preview?.setVolume(next.tonic); },
    };
  };
  const reset = () => {
    discard(); setDrone(false); setPlaying(false); setReplayTime(0); setError(null); setHeadphoneHint(false);
    recordedPosition.current = 0;
    setLatencyDraft(null);
    resetResult();
    setAttemptReset(value => value + 1);
    setState({ phase: 'idle' });
  };
  const stopReplay = useCallback(() => {
    const audio = replay.current;
    if (!audio) return;
    replayRequest.current++;
    audio.pause();
    audioSession.release();
    setPlaying(false);
    updateReplayPosition(audio);
  }, [audioSession, updateReplayPosition]);
  const seek = useCallback((time: number) => {
    const audio = replay.current;
    if (!audio) return;
    audio.currentTime = time;
    recordedPosition.current = time;
    setReplayTime(time);
  }, []);
  const cancelAlignment = () => {
    stopAnswer();
    stopReplay();
    seek(beforeAlignment.current);
    setReplayTime(beforeAlignment.current);
    setLatencyDraft(null);
    result.backToSheet();
  };
  const playRecording = () => {
    const audio = replay.current;
    if (!audio || answer.status !== 'ready') return;
    stopAnswer();
    setError(null);
    if (audio.ended) seek(0);
    setReplayTime(audio.currentTime);
    setFollowRun(value => value + 1);
    const request = ++replayRequest.current;
    setPlaying(true);
    const advice = audioSession.request();
    void audio.play().then(() => {
      if (replayRequest.current === request && replay.current === audio && !audio.paused) showAudioHint(advice);
    }).catch((reason: unknown) => {
      if (replayRequest.current !== request || replay.current !== audio) return;
      if (audio.paused) { audioSession.release(); setPlaying(false); }
      if (reason instanceof DOMException && reason.name === 'AbortError') return;
      setError('audioFailure');
    });
  };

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
    if (measuring || !bar || answer.status === 'preparing') return;
    stopReplay();
    stopAnswer();
    setError(null);
    const advice = audioSession.request();
    // Skip the unscored part of a cropped opening bar while keeping any
    // before-beat ornaments included in the existing answer.
    const clipStart = bar === melody.measures[0] && bar.clip?.from
      ? Math.min(melody.leadIn, answerNotes[0]?.start ?? melody.leadIn) : bar.start;
    const duration = bar.end - clipStart;
    const cursorEnd = Math.max(0, duration - .001);
    const clip = answer.status === 'ready' ? { buffer: answer.buffer, offset: clipStart } : {
      level: mix.answer,
      notes: answerNotes.flatMap(note => {
        const start = Math.max(note.start, clipStart) - clipStart;
        const end = Math.min(note.end, bar.end) - clipStart;
        return end > start ? [{ ...note, start, end }] : [];
      }),
    };
    try {
      // Slice the same aligned take used by full replay on the Web Audio clock.
      answerRun.current = playAnswerClip(clip, duration, failed => {
        answerRun.current = null;
        audioSession.release();
        setAnswerPlaying(false);
        if (failed) setError('audioFailure');
        else setReplayTime(clipStart + cursorEnd);
      }, elapsed => setReplayTime(clipStart + Math.min(elapsed, cursorEnd)));
      setReplayTime(clipStart);
      setFollowRun(value => value + 1);
      setAnswerPlaying(true);
      showAudioHint(advice);
    } catch {
      audioSession.release();
      setError('audioFailure');
    }
  }, [answer, answerNotes, audioSession, measure.visit, measuring, melody, mix.answer, showAudioHint, stopAnswer, stopReplay]);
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
  const positioned = state.phase === 'count' && !cropped || state.phase === 'sing'
    || state.phase === 'result' && (playing || answerPlaying || replayTime > 0);
  const canTap = !measuring && (state.phase === 'idle' || (state.phase === 'result' &&
    (answer.status === 'ready' || answer.status !== 'preparing' && answerNotes.length > 0)));
  const assessableNotes = take?.review.review.filter(note => note.status !== 'insufficientData').length ?? 0;
  const rankStatus = submission && submission.id === attempt?.id ? submission.status
    : result.sheet && assessableNotes > 0 && sightSingingResultSubmissionSchema.safeParse(attempt).success ? 'preview' : undefined;
  const settle = () => { if (board?.open) board.close(); else result.dismiss(); };

  return <div className="challenge-run" data-phase={state.phase} data-adjusting={adjusting || undefined}
    data-reviewing={result.reviewing || undefined} data-replaying={playing || answerPlaying || undefined}
    onKeyDown={event => {
      if (adjusting && event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        cancelAlignment();
      }
    }}>
    {adjusting && <PracticeAdjustmentHeader onBack={cancelAlignment} />}
    <ChallengeNotation score={document.score} voice={voice} partView={pendingMatch ? 'unmatched' : 'part'} melody={melody} measure={measure} elapsed={position}
      positioned={positioned} followRun={followRun} attemptReset={attemptReset} bpm={Number(bpm.toFixed(1))} feedback={feedback}
      showSolfege={showSolfege}
      onNote={canTap ? hit => {
        const inside = !cropped || parts.some(part => part.lines.some(({ voice: line, melody: phrase }) =>
          line.track === hit.track && line.staff === hit.staff && line.voice === hit.voice &&
          phrase.staffBeats.some(beat => beat.bar === hit.bar && beat.beatIndex === hit.beatIndex && beat.pitches.includes(hit.midi))));
        if (state.phase === 'result' || inside) selectNote(hit);
      } : undefined} onMeasure={state.phase === 'result' && canTap ? playMeasure : undefined}
      pitchFrames={pendingMatch ? undefined : displayFrames}
      traceMode={state.phase === 'sing' ? 'recording' : playing || answerPlaying ? 'replaying' : undefined}
      traceThrough={state.phase === 'sing' || state.phase === 'result' ? position : undefined} />

    {pitchTraceEnabled && <PitchGraph key={pendingMatch ? `part:${selected.id}` : voice.id} melody={melody} guideNotes={pendingMatch ? guides : undefined}
      visits={document.visits} measure={measure} attemptReset={attemptReset}
      measureSpan={pitchSpan} onMeasureSpanChange={setPitchSpan} rangeZoom={pitchRangeZoom} onRangeZoomChange={setPitchRangeZoom}
      frames={displayFrames ?? emptyFrames} elapsed={position}
      following={recording || playing || answerPlaying} singing={state.phase === 'sing'} reviewing={state.phase === 'result'}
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

    {(recording || state.phase === 'align') && <div className="challenge-controls challenge-transport">
      <div className={state.phase === 'sing' ? 'visually-hidden' : 'challenge-stage'} role="status">
        {state.phase === 'count' ? t('sight.count', { count: state.count }) : state.phase === 'permission' ? t('sight.waitingMicrophone')
          : state.phase === 'align' ? t('preparing') : inLeadIn ? t('sight.leadIn') : null}
        {state.phase === 'count' && <div className="challenge-count" aria-hidden="true">
          {Array.from({ length: melody.beats }, (_, index) => <span key={index} data-passed={index <= melody.beats - state.count} />)}
        </div>}
      </div>
      {state.phase !== 'count' && <button className="secondary-button challenge-stop" type="button" onClick={reset}>
        <Square size={15} aria-hidden="true" />{t('sight.stop')}
      </button>}
    </div>}

    {take && corrected && <section className="challenge-controls challenge-result practice-review-controls" aria-label={t('sight.review')}>
      {answer.status === 'ready' && <audio ref={attachReplay} src={answer.url} preload="auto"
        onLoadedMetadata={event => {
          const start = recordedPosition.current;
          if (start > 0) event.currentTarget.currentTime = start;
        }}
        onPlay={() => setPlaying(true)} onPause={event => {
          if (!event.currentTarget.paused) return;
          if (!answerRun.current) audioSession.release();
          setPlaying(false); updateReplayPosition(event.currentTarget);
        }}
        onTimeUpdate={event => updateReplayPosition(event.currentTarget)}
        onEnded={() => { if (!answerRun.current) audioSession.release(); setPlaying(false); }}
        onError={() => { if (!answerRun.current) audioSession.release(); setPlaying(false); setError('audioFailure'); }} />}
      <div className="practice-review-panel" inert={result.sheet}>
        {adjusting && <div className="practice-adjustment-controls challenge-result-adjustment">
          <LatencyControls value={latency} showDirection audioBusy={audioBusy || measuring} onMeasure={onMeasure} onChange={setLatencyDraft} />
        </div>}
        <PracticeReviewActions reviewing={result.reviewing && !board} playing={playing || answerPlaying}
          disabled={!answerPlaying && (measuring || answer.status === 'preparing' || answer.status === 'unavailable')}
          preparing={answer.status === 'preparing'} onReplay={() => {
            if (answerPlaying) stopAnswer();
            else if (answer.status === 'failed') retryAnswer();
            else if (playing) stopReplay();
            else playRecording();
          }} onRetry={() => { finish(); reset(); }} doneDisabled={measuring}
          onDone={adjusting ? () => {
            stopReplay();
            stopAnswer();
            if (latency !== take.latency) {
              onLatency(latency);
              setState({ ...take, latency, review: corrected });
            }
            setLatencyDraft(null);
            result.backToSheet();
          } : undefined} />
      </div>
    </section>}

    <PracticeResultSheet open={result.sheet} returning={result.returning} board={board} voiceId={take?.review.line.voice.id ?? voice.id}
      attempt={attempt && rankStatus ? { ...attempt, status: rankStatus } : undefined}
      grade={take && {
        score: take.review.score.percent === null ? t('sight.takeComplete') : t('sight.takeScore', { score: formatScore(take.review.score.percent) }),
        badges: <ScoreBadges badge={take.review.badge} perfect={take.review.score.perfect} writtenOctave={take.review.score.writtenOctave} size={26} />,
        detail: assessableNotes ? t('resultSheet.sungNotes', { matched: take.review.score.matched, total: assessableNotes })
          : t('resultSheet.noScorableNotes'),
      }}
      delay={take && result.sheet ? { mode: mix.delayMode, onMode: onDelayMode,
        autoShift: take.autoDelay === take.latency ? take.captureLatency - take.latency : undefined,
        onAdjust: () => {
          beforeAlignment.current = recordedPosition.current;
          setLatencyDraft(take.latency);
          result.adjust();
        },
      } : undefined}
      onDismiss={settle} onAcknowledge={() => {
        if (result.sheet && board && navigator.onLine) finish();
        settle();
      }} />
  </div>;
}
