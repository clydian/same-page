import { MicrophoneNotice } from '../playback/microphone-notice';
import { playbackAudioSession } from '@same-page/player/playback-audio-session';
import { Mic, Play, Square, UsersRound, createLucideIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useMessages } from '../../i18n';
import { sightSingingResultSubmissionSchema, type SightSingingResultSubmission } from '../../shared/sight-singing-results';
import { PlaybackAudioHint } from '../playback/playback-audio-hint';
import type { PracticeDelayMode } from '../playback/practice-delay-controls';
import { PracticeAdjustmentHeader, PracticeResultSheet, PracticeReviewActions, type PracticeAutomaticAlignment, type PracticeBoard } from '../playback/practice-result';
import { usePracticeResult, usePracticeSubmission } from '../playback/use-practice-result';
import { holdUpdate } from '../updates/update-safety';
import { beginCapture, type createPracticeCue, playAnswerClip, playNote, playSustainedTonic, type CaptureError } from './challenge-audio';
import { LatencyControls } from './challenge-latency-setting';
import { ChallengeNotation } from './challenge-notation';
import { notationVisits } from './notation-feedback';
import { previewDuration, startingPitch, type NotationNoteHit } from './note-preview';
import { useHeadphoneHint } from './use-headphone-hint';
import { ChallengeAudioToggle, ChallengePartControl, ChallengeSpeedControl, type ChallengeSpeed } from './challenge-setup-controls';
import { useSightSingingScoreFormat } from './format-score';
import { PitchGraph } from './pitch-graph';
import { melodyAtSpeed, playbackNotesAtSpeed, targetPitches, voicePlayback, type MelodyMeasure, type MelodyScore } from './melody';
import { pitchName, type PitchFrame } from './pitch-feedback';
import type { PracticeResultSaveStatus } from './result-publication';
import { ScoreBadges } from './score-badge';
import type { useSingingBacking } from './use-singing-backing';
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
type SingingTake = { phase: 'result'; id: string; frames: PitchFrame[]; captureLatency: number; recording: Blob; finishedAt?: number;
  latency: number; review: ReturnType<typeof reviewSingingPart>; delayMode: PracticeDelayMode;
  alignment?: PracticeAutomaticAlignment; sampleStep?: number };
type RunState = { phase: 'idle' | 'permission' | 'align' }
  | { phase: 'count'; count: number }
  | { phase: 'sing'; frame: PitchFrame; frames: PitchFrame[] }
  | SingingTake;
type AlignmentOutcome = SingingAlignment | { kind: 'unavailable' };

function createAlignmentWorker() {
  try {
    return new Worker(new URL('./take-alignment.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return undefined;
  }
}

function withAlignment(take: SingingTake, alignment: AlignmentOutcome): SingingTake {
  if (alignment.kind !== 'aligned') return { ...take, alignment: alignment.kind };
  return { ...take, latency: alignment.delay, review: alignment.review, sampleStep: alignment.sampleStep,
    alignment: take.captureLatency - alignment.delay };
}

export function ChallengeRun({ practiceCue, document, selected, parts, selectPart, questionVersion, pitchTraceEnabled, showSolfege,
  mix, reviewTools, playback, exerciseControl, onScored, board, onAudioBusy, measuring, onMeasure, panelOpen }: {
  playback: ReturnType<typeof useSingingBacking>;
  exerciseControl?: ReactNode;
  reviewTools: HTMLDivElement | null;
  practiceCue: ReturnType<typeof createPracticeCue>;
  document: MelodyScore; selected: SingingPart; parts: SingingPart[];
  selectPart: (id: string) => void; questionVersion: number;
  pitchTraceEnabled: boolean; showSolfege: boolean; mix: ChallengeMix; onAudioBusy: (busy: boolean) => void; measuring: boolean;
  onMeasure: (busy: boolean) => void; panelOpen: boolean;
  onScored: (take: SightSingingResultSubmission) => Promise<PracticeResultSaveStatus | undefined>;
  board?: PracticeBoard;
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
  const publicEnsemble = !!exerciseControl && parts.length > 1;
  const [backing, setBacking] = useState(publicEnsemble);
  const [listening, setListening] = useState<'scorePart' | 'otherParts' | 'allParts'>();
  const accompaniment = useMemo(() => backing && playback && !playback.unavailable
    ? playback.otherParts.map(notes => playbackNotesAtSpeed(notes, speed)) : [], [backing, playback, speed]);
  const [state, setState] = useState<RunState>({ phase: 'idle' });
  const [headphoneHint, setHeadphoneHint] = useHeadphoneHint();
  const [sounding, setSounding] = useState<NotationNoteHit>();
  const [answerPlaying, setAnswerPlaying] = useState(false);
  const [clipVisit, setClipVisit] = useState<number>();
  const [ended, setEnded] = useState(false);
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
  const run = useRef<{ stop: () => void; finish?: () => void; setMix?: (mix: Pick<ChallengeMix, 'backing' | 'tonic' | 'metronome'>) => void } | null>(null);
  const tonicPreview = useRef<ReturnType<typeof playSustainedTonic> | null>(null);
  const answerRun = useRef<ReturnType<typeof playAnswerClip> | null>(null);
  const take = state.phase === 'result' ? state : undefined;
  const latency = latencyDraft ?? take?.latency ?? mix.latency;
  const corrected = useMemo(() => take && (latency === take.latency ? take.review :
    reviewSingingPart(lines, take.frames, (latency - take.captureLatency) / 1000, take.sampleStep)),
    [take, latency, lines]);
  const { voice, melody, answer: answerNotes } = corrected?.line ?? preview;
  // Keep any pickup ornaments belonging to the scored excerpt.
  const replayStart = melody.measures[0].clip?.from
    ? Math.min(melody.leadIn, answerNotes[0]?.start ?? melody.leadIn) : 0;
  const pendingMatch = !corrected && lines.length > 1;
  const { answer, retryAnswer } = useChallengeAnswer(take?.recording, corrected?.review, answerNotes, melody.duration, latency);
  const recording = state.phase === 'permission' || state.phase === 'count' || state.phase === 'sing';
  const audioBusy = Boolean(sounding) || recording || state.phase === 'align' || take?.alignment === 'pending' || answerPlaying || drone;
  useEffect(() => { onAudioBusy(audioBusy); return () => onAudioBusy(false); }, [audioBusy, onAudioBusy]);
  const stopAnswer = useCallback(() => {
    if (!answerRun.current) return;
    answerRun.current();
    answerRun.current = null;
    setListening(undefined);
    setAnswerPlaying(false);
    audioSession.release();
  }, [audioSession]);
  useEffect(() => { stopAnswer(); }, [latency, stopAnswer]);
  useEffect(() => { answerRun.current?.setMix(mix); }, [mix]);
  const release = useCallback(() => {
    stopAnswer();
    const active = run.current;
    run.current = null;
    active?.stop();
    setSounding(undefined);
    if (!tonicPreview.current) audioSession.release();
  }, [audioSession, stopAnswer]);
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
      setState(current => {
        if (current.phase === 'result' && current.alignment === 'pending') return { ...current, alignment: 'unavailable' };
        return current.phase === 'permission' || current.phase === 'count' || current.phase === 'sing' || current.phase === 'align'
          ? { phase: 'idle' } : current;
      });
    };
    const pageHide = () => { discard(); setDrone(false); setHeadphoneHint(false); setLatencyDraft(null); resetResult(); setState({ phase: 'idle' }); };
    window.document.addEventListener('visibilitychange', interrupt);
    window.addEventListener('pagehide', pageHide);
    return () => {
      window.document.removeEventListener('visibilitychange', interrupt);
      window.removeEventListener('pagehide', pageHide);
      discard();
    };
  }, [discard, release, resetResult, stopTonic, setHeadphoneHint]);

  useEffect(() => { tonicPreview.current?.setPitch(melody.tonic); }, [melody.tonic]);
  const { backing: backingVolume, tonic: tonicVolume, metronome } = mix;
  useEffect(() => {
    tonicPreview.current?.setVolume(tonicVolume);
    run.current?.setMix?.({ backing: backingVolume, tonic: tonicVolume, metronome });
  }, [backingVolume, tonicVolume, metronome]);

  const assessableNotes = useMemo(() => take?.review.frames.some(frame => frame.midi !== null)
    ? take.review.review.filter(note => note.status !== 'insufficientData').length : 0, [take]);
  const attempt = useMemo((): SightSingingResultSubmission | undefined => {
    if (!take || !assessableNotes) return undefined;
    // Both the preview and the save use the last applied alignment.
    const { score, badge, line: { voice } } = take.review;
    if (score.percent === null) return undefined;
    return { id: take.id, score: score.percent, speed, perfect: score.perfect, writtenOctave: score.writtenOctave, badge,
      version: questionVersion, voiceId: voice.id, voiceName: selected.label };
  }, [take, assessableNotes, questionVersion, selected.label, speed]);
  const { confirm, status: submissionStatus } = usePracticeSubmission(attempt, onScored);

  const listen = (part: NonNullable<typeof listening>) => {
    discard();
    setDrone(false);
    if (part === listening) return;
    practiceCue.cancel();
    const other = playback?.otherParts.map(notes => playbackNotesAtSpeed(notes, speed)) ?? [];
    const tracks = part === 'scorePart' ? [answerNotes] : part === 'otherParts' ? other : [answerNotes, ...other];
    const advice = audioSession.request();
    try {
      answerRun.current = playAnswerClip({ notes: tracks.flat(), level: 1 / Math.sqrt(tracks.length) }, melody.duration,
        failed => { stopAnswer(); if (failed) setError('audioFailure'); }, setReplayTime);
      setError(null);
      setReplayTime(0);
      setFollowRun(value => value + 1);
      setListening(part);
      setAnswerPlaying(true);
      showAudioHint(advice);
    } catch {
      audioSession.release();
      setError('audioFailure');
    }
  };

  const toggleTonic = () => {
    if (listening) stopAnswer();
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

  const analyze = (worker: Worker | undefined, frames: PitchFrame[], captureLatency: number,
    complete: (alignment: AlignmentOutcome) => void) => {
    if (!worker) {
      complete({ kind: 'unavailable' });
      return;
    }
    const analysisRun = { stop: () => worker.terminate() };
    run.current = analysisRun;
    const receive = (alignment: AlignmentOutcome) => {
      if (run.current !== analysisRun) return;
      release();
      complete(alignment);
    };
    worker.onmessage = ({ data }: MessageEvent<SingingAlignment>) => receive(data);
    worker.onerror = worker.onmessageerror = () => receive({ kind: 'unavailable' });
    try {
      worker.postMessage([lines, frames, captureLatency]);
    } catch {
      receive({ kind: 'unavailable' });
    }
  };

  const start = () => {
    practiceCue.cancel();
    const captureLatency = mix.latency;
    // Transfer the audible oscillator to the capture session without restarting it.
    const preview = tonicPreview.current;
    discard(true);
    tonicPreview.current = null;
    setClipVisit(undefined); setEnded(false);
    setReplayTime(0); setError(null); setHeadphoneHint(false);
    setFollowRun(value => value + 1);
    // Declare simultaneous output and capture before the gesture starts Web Audio and getUserMedia.
    const advice = audioSession.request('play-and-record');
    setState({ phase: 'permission' });
    const takeId = crypto.randomUUID();
    const releaseUpdate = holdUpdate();
    let finishedAt: number | undefined;
    let paint = 0;
    let latest: Extract<RunState, { phase: 'sing' }>;
    // Load the scorer while recording, including if the connection drops during the take.
    let analysis = mix.delayMode === 'auto' ? createAlignmentWorker() : undefined;
    if (analysis) analysis.onerror = () => { analysis?.terminate(); analysis = undefined; };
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
        const complete = (alignment?: AlignmentOutcome) => {
          const completed: SingingTake = { phase: 'result', id: takeId, frames, captureLatency, recording, finishedAt,
            latency: captureLatency, review: alignment?.kind === 'aligned' ? alignment.review : reviewSingingPart(lines, frames, 0),
            delayMode: mix.delayMode };
          setState(alignment ? withAlignment(completed, alignment) : completed);
          result.complete();
        };
        if (mix.delayMode === 'fixed') { complete(); return; }
        if (worker) setState({ phase: 'align' });
        analyze(worker, frames, captureLatency, complete);
      },
      onError: reason => { releaseUpdate(); discard(); setDrone(false); setError(reason); setState({ phase: 'idle' }); },
    }, accompaniment, mix, captureLatency, preview?.context);
    run.current = {
      stop: () => { cancelAnimationFrame(paint); capture.stop(); analysis?.terminate(); releaseUpdate(); },
      finish: () => { finishedAt = latest.frame.time; preview?.setVolume(0); capture.finish(); },
      setMix: next => { capture.setMix(next); preview?.setVolume(next.tonic); },
    };
  };
  const reset = () => {
    discard(); setDrone(false); setReplayTime(0); setError(null); setHeadphoneHint(false);
    setClipVisit(undefined); setEnded(false);
    setLatencyDraft(null);
    resetResult();
    setAttemptReset(value => value + 1);
    setState({ phase: 'idle' });
  };
  const cancelAlignment = () => {
    stopAnswer();
    setReplayTime(beforeAlignment.current);
    setLatencyDraft(null);
    result.backToSheet();
  };
  const changeDelayMode = (delayMode: PracticeDelayMode) => {
    if (!take || delayMode === take.delayMode) return;
    release();
    if (delayMode === 'fixed') {
      setState({ ...take, delayMode, alignment: undefined });
      return;
    }
    const pending: SingingTake = { ...take, delayMode, alignment: 'pending' };
    setState(pending);
    analyze(createAlignmentWorker(), take.frames, take.captureLatency, alignment => setState(withAlignment(pending, alignment)));
  };
  const firstIssue = useMemo(() => {
    const rows = corrected?.review;
    return rows?.find(row => row.status === 'wrongNote' || row.status === 'missed')
      ?? rows?.find(row => row.status === 'sharp' || row.status === 'flat');
  }, [corrected]);
  const clip = melody.measures.find(bar => bar.visit === clipVisit);
  const idlePosition = result.reviewing && !answerPlaying && !clip && replayTime === 0;
  const position = listening ? replayTime : state.phase === 'sing' ? state.frame.time : state.phase === 'result'
    ? idlePosition ? firstIssue?.note.start ?? replayStart : replayTime : 0;
  const inLeadIn = state.phase === 'sing' && position < melody.leadIn;
  const canFinish = state.phase === 'sing' && !inLeadIn;
  const measure = clip ?? melody.measures.find(bar => position < bar.end) ?? melody.measures[melody.measures.length - 1];
  const target = !pendingMatch && melody.notes.find(note => note.start <= position && position < note.end);
  const review = corrected?.review;
  const displayFrames = corrected?.frames ?? (state.phase === 'sing' ? state.frames : undefined);
  const feedback = useMemo(() => review?.flatMap(row => row.note.beatIndex === undefined ? [] : [{
    bar: row.note.bar, beatIndex: row.note.beatIndex, visit: row.note.visit, status: row.status, midi: row.target ?? undefined, cents: row.cents,
    sung: row.sung, unrecorded: !assessableNotes || take?.finishedAt !== undefined && row.note.start >= take.finishedAt,
  }]), [review, assessableNotes, take]);

  const playBar = (bar?: MelodyMeasure, resume?: number) => {
    if (measuring || answer.status === 'preparing') return;
    const clipStart = resume ?? (!bar || bar === melody.measures[0] ? replayStart : bar.start);
    const clipEnd = bar?.end ?? melody.duration;
    stopAnswer();
    setClipVisit(bar?.visit);
    setEnded(false);
    setError(null);
    const advice = audioSession.request();
    const duration = clipEnd - clipStart;
    const cursorEnd = Math.max(0, duration - .001);
    const source = answer.status === 'ready' ? { stems: answer.stems, levels: mix, offset: clipStart } : {
      level: mix.answer,
      notes: answerNotes.flatMap(note => {
        const start = Math.max(note.start, clipStart) - clipStart;
        const end = Math.min(note.end, clipEnd) - clipStart;
        return end > start ? [{ ...note, start, end }] : [];
      }),
    };
    try {
      // Slice the same aligned take used by full replay on the Web Audio clock.
      answerRun.current = playAnswerClip(source, duration, failed => {
        answerRun.current = null;
        audioSession.release();
        setAnswerPlaying(false);
        if (failed) setError('audioFailure');
        else { setEnded(true); setReplayTime(clipStart + cursorEnd); }
      }, elapsed => setReplayTime(clipStart + Math.min(elapsed, cursorEnd)));
      setReplayTime(clipStart);
      setFollowRun(value => value + 1);
      setAnswerPlaying(true);
      showAudioHint(advice);
    } catch {
      audioSession.release();
      setError('audioFailure');
    }
  };
  const playMeasure = (index: number) => {
    const visit = notationVisits(melody.measures, measure.visit).get(index);
    const bar = melody.measures.find(item => item.visit === visit);
    if (bar) playBar(bar);
  };
  const paused = !answerPlaying && !ended && (clip !== undefined || replayTime > replayStart);
  const previewNote = (hit: NotationNoteHit, duration: number, context?: AudioContext) => {
    release();
    const advice = audioSession.request();
    try {
      const stop = playNote(hit.midi, duration, { context, onStart: () => setSounding(hit) }, failed => {
        run.current = null;
        setSounding(undefined);
        if (!tonicPreview.current) audioSession.release();
        if (failed && !context) setError('audioFailure');
      });
      run.current = { stop };
      if (!context) { setError(null); showAudioHint(advice); }
    } catch {
      if (!tonicPreview.current) audioSession.release();
      if (!context) setError('audioFailure');
    }
  };
  const cuePart = () => {
    const first = startingPitch(lines);
    if (!first || state.phase !== 'idle' || panelOpen || measuring || window.document.hidden) {
      practiceCue.cancel();
      return;
    }
    const context = practiceCue.take();
    if (context) previewNote(first.hit, first.duration, context);
  };
  const selectNote = (hit: NotationNoteHit) => {
    if (state.phase === 'result') { playMeasure(hit.bar); return; }
    const duration = previewDuration(document, parts, melody, hit, speed);
    if (duration && duration > 0) previewNote(hit, duration);
  };

  const bpm = melody.tempoMarks.reduce((tempo, mark) => mark.start <= position ? mark.bpm : tempo, melody.tempo.bpm * speed);
  const cropped = melody.measures.some(bar => bar.clip);
  const positioned = !!listening || state.phase === 'count' && !cropped || state.phase === 'sing'
    || state.phase === 'result' && (result.reviewing || answerPlaying || replayTime > 0);
  const canTap = !measuring && (state.phase === 'idle' || (state.phase === 'result' &&
    (answer.status === 'ready' || answer.status !== 'preparing' && answerNotes.length > 0)));
  const rankStatus = submissionStatus
    ?? (result.sheet && sightSingingResultSubmissionSchema.safeParse(attempt).success ? 'preview' : undefined);
  const settle = () => {
    if (board?.open) board.close();
    else {
      if (take?.alignment === 'pending') changeDelayMode('fixed');
      result.dismiss();
    }
  };

  return <div className="challenge-run" data-phase={state.phase} data-adjusting={adjusting || undefined}
    data-reviewing={result.reviewing || undefined} data-replaying={answerPlaying || undefined}
    onKeyDown={event => {
      if (adjusting && event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        cancelAlignment();
      }
    }}>
    {adjusting && <PracticeAdjustmentHeader onBack={cancelAlignment} />}
    <ChallengeNotation solo={document.score.tracks.length === 1 && document.singingVoices.length === 1} reviewTools={reviewTools} reviewCursor={result.reviewing ? answerPlaying || paused : undefined} score={document.score} voice={voice} partView={pendingMatch ? 'unmatched' : 'part'} melody={melody} measure={measure} elapsed={position}
      positioned={positioned} followRun={followRun} attemptReset={attemptReset} bpm={Number(bpm.toFixed(1))} feedback={feedback}
      showSolfege={showSolfege}
      onReady={cuePart} sounding={sounding} onNote={canTap ? selectNote : undefined} onMeasure={state.phase === 'result' && canTap ? playMeasure : undefined}
      pitchFrames={pendingMatch ? undefined : displayFrames}
      traceMode={state.phase === 'sing' ? 'recording' : answerPlaying ? 'replaying' : undefined}
      traceThrough={state.phase === 'sing' || state.phase === 'result' ? position : undefined} />

    {(pitchTraceEnabled || state.phase === 'result') && <PitchGraph key={pendingMatch ? `part:${selected.id}` : voice.id} melody={melody} guideNotes={pendingMatch ? guides : undefined}
      visits={document.visits} measure={measure} attemptReset={attemptReset}
      onBar={state.phase === 'result' && canTap ? bar => playBar(bar) : undefined}
      reviewCursor={answerPlaying || paused} measureSpan={pitchSpan} onMeasureSpanChange={setPitchSpan} rangeZoom={pitchRangeZoom} onRangeZoomChange={setPitchRangeZoom}
      frames={displayFrames ?? emptyFrames} elapsed={position}
      following={recording || answerPlaying} singing={state.phase === 'sing'} reviewing={state.phase === 'result'}
      activeTarget={target && !take ? targetPitches(target).map(pitchName).join(' / ') : undefined} />}

    {error && <MicrophoneNotice error={error} />}
    <div className="challenge-audio-notice">
      <div className="challenge-audio-hints">
        <PlaybackAudioHint session={audioSession} message={audioHint ? t('audioHint') : undefined} />
        {(drone || accompaniment.length > 0) && headphoneHint}
      </div>
    </div>
    {state.phase === 'idle' && <div className="challenge-controls challenge-setup">
      {publicEnsemble && <div className="public-exercise-options">
        {exerciseControl}
        <div role="group" aria-label={t('sight.preview')}>
          {(['scorePart', 'otherParts', 'allParts'] as const).map(part => {
            const active = listening === part;
            const Icon = active ? Square : Play;
            const label = part === 'scorePart' ? t('sight.scorePart') : t(part);
            return <button key={part} type="button" aria-pressed={active} className="challenge-option"
              aria-label={`${active ? t('sight.stop') : t('sight.preview')} · ${label}`}
              disabled={measuring || (part !== 'scorePart' && (!playback || playback.unavailable))}
              onClick={() => listen(part)}><Icon size={15} aria-hidden="true" />{label}</button>;
          })}
        </div>
      </div>}
      <div className="challenge-practice-controls">
        {exerciseControl && !publicEnsemble ? exerciseControl : <ChallengePartControl label={t('sight.singVoice')} value={selected.id} options={parts}
          onChange={id => { release(); practiceCue.prepare(); selectPart(id); }} />}
        <ChallengeSpeedControl speed={speed} onChange={value => { if (listening) stopAnswer(); setSpeed(value); }} />
        <ChallengeAudioToggle icon={TuningFork} label={t('sight.sustainedTonic')} pressed={drone}
          disabled={measuring} onClick={toggleTonic} />
        {playback && <ChallengeAudioToggle icon={UsersRound} label={t('sight.ensembleBacking')} pressed={accompaniment.length > 0}
          disabled={playback.unavailable} onClick={() => {
            setBacking(!backing); if (!backing) setHeadphoneHint(true);
          }} />}
      </div>
      {playback?.unavailable && <small>{t('sight.backingUnavailable')}</small>}
      <button className="primary-button challenge-start" type="button" disabled={measuring} onClick={start}><Mic size={18} aria-hidden="true" />{t(error ? 'retry' : 'sight.start')}</button>
    </div>}

    {(recording || state.phase === 'align') && <div className="challenge-controls challenge-transport">
      <div className={state.phase === 'sing' ? 'visually-hidden' : 'challenge-stage'} role="status">
        {state.phase === 'count' ? t('sight.count', { count: state.count }) : state.phase === 'permission' ? t('sight.waitingMicrophone')
          : state.phase === 'align' ? t('preparing') : inLeadIn ? t('sight.leadIn') : null}
        {state.phase === 'count' && <div className="challenge-count" aria-hidden="true">
          {Array.from({ length: melody.beats }, (_, index) => <span key={index} data-passed={index <= melody.beats - state.count} />)}
        </div>}
      </div>
      <button className="secondary-button challenge-stop" type="button" onClick={canFinish ? () => run.current?.finish?.() : reset}>
        <Square size={15} aria-hidden="true" />{canFinish ? t('sight.finishEarly') : state.phase === 'count' ? t('cancel') : t('sight.stop')}
      </button>
    </div>}

    {take && corrected && <section className="challenge-controls challenge-result practice-review-controls" aria-label={t('sight.review')}>
      <div className="practice-review-panel" inert={result.sheet}>
        {adjusting && <div className="practice-adjustment-controls challenge-result-adjustment">
          <LatencyControls value={latency} showDirection audioBusy={audioBusy || measuring} onMeasure={onMeasure} onChange={setLatencyDraft} />
        </div>}
        <PracticeReviewActions reviewing={result.reviewing && !board} playing={answerPlaying}
          paused={paused} muted={!mix.voice && !mix.answer}
          disabled={!answerPlaying && (measuring || answer.status === 'preparing' || answer.status === 'unavailable')}
          preparing={answer.status === 'preparing'} onReplay={() => {
            if (answerPlaying) stopAnswer();
            else if (answer.status === 'failed') retryAnswer();
            else if (paused) playBar(clip, replayTime);
            else playBar();
          }} onRetry={reset} doneDisabled={measuring}
          onDone={adjusting ? () => {
            stopAnswer();
            setClipVisit(undefined); setEnded(false); setReplayTime(0);
            if (latency !== take.latency) setState({ ...take, latency, review: corrected });
            setLatencyDraft(null);
            result.backToSheet();
          } : undefined} />
      </div>
    </section>}

    <PracticeResultSheet open={result.sheet} returning={result.returning} board={board} voiceId={selected.id}
      attempt={attempt && rankStatus ? { ...attempt, status: rankStatus } : undefined}
      grade={take && {
        score: take.review.score.percent === null || !assessableNotes ? t('sight.takeComplete') : t('sight.takeScore', { score: formatScore(take.review.score.percent) }),
        badges: <ScoreBadges badge={take.review.badge} perfect={take.review.score.perfect} writtenOctave={take.review.score.writtenOctave} size={26} />,
        detail: assessableNotes ? t('resultSheet.sungNotes', { matched: take.review.score.matched, total: assessableNotes })
          : t('resultSheet.noScorableNotes'),
      }}
      delay={take && result.sheet ? { mode: take.delayMode, onMode: changeDelayMode, alignment: take.alignment,
        onAdjust: () => {
          beforeAlignment.current = clip ? 0 : replayTime;
          setClipVisit(undefined); setReplayTime(0); setEnded(false);
          setLatencyDraft(take.latency);
          result.adjust();
        },
      } : undefined}
      onDismiss={settle} onConfirm={confirm} />
  </div>;
}
