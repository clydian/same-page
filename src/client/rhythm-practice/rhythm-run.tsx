import { Drum, Play, Square, Timer, UsersRound } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useMessages } from '../../i18n';
import { rhythmLatencyLimit, type RhythmResultSubmission } from '../../shared/rhythm-results';
import { loadPracticeClicks, practiceBeatAccent, schedulePracticeClick, schedulePracticeClicks } from '../playback/practice-metronome';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { notationVisits } from '../sight-singing/notation-feedback';
import { ChallengeNotation } from '../sight-singing/challenge-notation';
import { LatencyStepper, type PracticeDelayMode } from '../playback/practice-delay-controls';
import { PracticeAdjustmentHeader, PracticeResultSheet, PracticeReviewActions, PracticeReviewSummary, type PracticeBoard } from '../playback/practice-result';
import { usePracticeResult, usePracticeSubmission } from '../playback/use-practice-result';
import { scheduleRhythmReplayTaps } from './replay-sound';
import type { createPracticeCue } from '../sight-singing/challenge-audio';
import { ChallengeAudioToggle, ChallengePartControl, ChallengeSpeedControl, type ChallengeSpeed } from '../sight-singing/challenge-setup-controls';
import { useSightSingingScoreFormat } from '../sight-singing/format-score';
import type { PracticeResultSaveStatus } from '../sight-singing/result-publication';
import { ScoreBadges } from '../sight-singing/score-badge';
import { RhythmAudioRun } from './audio-run';
import { RhythmLiveTrack, type RhythmLiveTrackHandle } from './live-track';
import { buildRhythmReview } from './review-points';
import { RhythmReviewTrack } from './review-track';
import { rhythmClickBuffer, useRhythmReplay, type RhythmReviewMix } from './replay';
import { createChoirBacking, scheduleChoirBacking } from '../sight-singing/choir-backing';
import { otherPartsPlayback, playbackNotesAtSpeed, selectedPartPlayback, type MelodyScore, type MelodyVoice } from '../sight-singing/melody';
import type { RhythmMark } from './review-marks';
import { acceptsRhythmTap, captureEnd, compensatedRhythmTap, lockRhythmTiming, rhythmBadgeForScore, rhythmElapsed, scoreRhythm, type RhythmRunTiming, type RhythmScore, type RhythmTargetTiming } from './scoring';
import { alignRhythmTake, type TakeAlignment } from './take-alignment';
import type { RhythmTimeline } from './timeline';
import './rhythm-run.css';

export type RhythmOption = { voice: MelodyVoice; timeline: RhythmTimeline; label: string };
type Run = {
  audio: RhythmAudioRun; timing: RhythmRunTiming; delay: number; targets: RhythmTargetTiming[]; taps: number[];
  startStamp: number; countDuration: number;
};
type Phase = 'ready' | 'loading' | 'count' | 'tap' | 'review';
type View = { phase: Phase; elapsed: number; count: number; live?: Pick<Run, 'timing' | 'delay'> };
type Take = Pick<Run, 'targets' | 'taps' | 'timing' | 'delay'> & {
  original: RhythmScore; alignment?: TakeAlignment;
  appliedShift: number; delayMode: PracticeDelayMode;
  setup: Omit<RhythmResultSubmission, 'score' | 'delay' | 'rhythmBadge'>;
};

const ready: View = { phase: 'ready', elapsed: 0, count: 0 };
const beatGlyph: Partial<Record<number, string>> = { 2: '𝅗𝅥', 4: '♩', 8: '♪', 16: '𝅘𝅥𝅯' };

function scoreAtShift(take: Take, shift: number) {
  const delay = take.delay - shift;
  if (take.alignment?.kind === 'aligned' && take.alignment.delay === delay) return take.alignment.score;
  return shift === 0 ? take.original : scoreRhythm(take.targets, take.taps, take.timing, delay);
}

function autoAlignTake(take: Take): Take {
  const alignment = alignRhythmTake(take.targets, take.taps, take.timing, take.delay, take.original);
  return { ...take, delayMode: 'auto', alignment,
    appliedShift: alignment.kind === 'aligned' ? take.delay - alignment.delay : take.appliedShift };
}

export function RhythmRun({ practiceCue, document: scoreDocument, selected, voices, selectVoice, visitLabel, delay, delayMode, panelOpen,
  questionVersion, onResult, board, onAudioBusy, mix, setMix }: {
  practiceCue: ReturnType<typeof createPracticeCue>; document: MelodyScore; selected: RhythmOption; voices: RhythmOption[]; selectVoice: (id: string) => void;
  visitLabel: (index: number) => string; delay: number; delayMode: PracticeDelayMode;
  questionVersion: number; panelOpen: boolean; onResult: (attempt: RhythmResultSubmission) => Promise<PracticeResultSaveStatus | undefined>;
  board?: PracticeBoard; mix: RhythmReviewMix; setMix: (change: (current: RhythmReviewMix) => RhythmReviewMix) => void;
  onAudioBusy: (busy: boolean) => void;
}) {
  const t = useMessages('practice');
  const formatScore = useSightSingingScoreFormat();
  const { timeline, voice } = selected;
  const active = useRef<Run>(null);
  const pad = useRef<HTMLButtonElement>(null);
  const liveTrack = useRef<RhythmLiveTrackHandle>(null);
  const flash = useRef<HTMLSpanElement>(null), pulse = useRef<Animation>(null);
  const [view, setView] = useState<View>(ready);
  const [take, setTake] = useState<Take>();
  const [manualShift, setManualShift] = useState<number>();
  const result = usePracticeResult(panelOpen);
  const { adjusting } = result;
  const shiftSlider = useRef<HTMLInputElement>(null);
  // A positive shift moves a tap later. Scoring continues to subtract the
  // effective compensation from the raw timestamp.
  const initialDelay = take?.delay ?? delay;
  const alignment = take?.alignment;
  const aligned = alignment?.kind === 'aligned';
  const defaultShift = aligned ? -alignment.shift : 0;
  const shift = manualShift ?? take?.appliedShift ?? 0;
  const effectiveDelay = initialDelay - shift;
  const takeScore = useMemo(() => take && scoreAtShift(take, take.appliedShift), [take]);
  const review = useMemo(() => take && (shift === take.appliedShift ? takeScore : scoreAtShift(take, shift)), [take, takeScore, shift]);
  const submission: RhythmResultSubmission | undefined = take && takeScore && takeScore.points > 0 ? {
    ...take.setup, score: takeScore.points, delay: take.delay - take.appliedShift, rhythmBadge: rhythmBadgeForScore(takeScore),
  } : undefined;
  const { confirm, status: submissionStatus } = usePracticeSubmission(submission, onResult);
  const [reviewPick, setReviewPick] = useState<{ key: string; revision: number }>();
  const [speed, setSpeed] = useState<ChallengeSpeed>(1);
  const [metronome, setMetronome] = useState(true);
  const [backing, setBacking] = useState(false);
  const accompaniment = useMemo(() => otherPartsPlayback(scoreDocument, voice, timeline), [scoreDocument, voice, timeline]);
  const hasBacking = !accompaniment.unavailable && accompaniment.otherParts.length > 0;
  const playingBacking = backing && hasBacking;
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState(false);
  const [clipVisit, setClipVisit] = useState<number>();
  const { time: replayTime, playing, ended, stop: stopReplay, play } = useRhythmReplay(mix, () => setFailure(true));
  const reviewView = useMemo(() => review && take ? buildRhythmReview(review, timeline, take.timing.speed) : null, [review, take, timeline]);
  const points = reviewView?.points;
  const picked = points?.find(point => point.key === reviewPick?.key) ?? points?.find(point => point.status !== 'onTime') ?? points?.[0];
  const inspect = useCallback((key: string) => {
    stopReplay(true);
    setClipVisit(undefined);
    setReviewPick(previous => ({ key, revision: (previous?.revision ?? 0) + 1 }));
  }, [stopReplay]);
  useEffect(() => { stopReplay(true); }, [effectiveDelay, stopReplay]);
  const busy = view.phase === 'count' || view.phase === 'tap' || view.phase === 'loading';
  useEffect(() => { onAudioBusy(busy || playing); return () => onAudioBusy(false); }, [busy, playing, onAudioBusy]);

  const demonstration = useRef<() => void>(undefined);
  const stopDemo = useCallback(() => {
    demonstration.current?.();
    demonstration.current = undefined;
  }, []);
  useEffect(() => {
    if (panelOpen) stopDemo();
    return stopDemo;
  }, [panelOpen, stopDemo]);
  // Demonstrate the selected line's attacks, including syncopation and ties.
  const demonstrate = (bar?: number) => {
    stopDemo();
    if (panelOpen || view.phase !== 'ready' || document.hidden) return practiceCue.cancel();
    if (bar !== undefined) practiceCue.prepare();
    const audio = practiceCue.take();
    if (!audio) return;
    const visit = bar === undefined ? timeline.targets[0].visit : timeline.measures.find(item => item.bar === bar)?.visit;
    const targets = timeline.targets.filter(target => target.visit === visit);
    const close = () => { void audio.close().catch(() => {}); };
    if (!targets.length) return close();
    try {
      const buffer = rhythmClickBuffer(audio);
      const taps = targets.map(({ time }) => ({ time: (time - targets[0].time) / speed, accent: 0 as const }));
      const cancel = scheduleRhythmReplayTaps(audio, buffer, audio.currentTime + .03, taps);
      const timer = setTimeout(stopDemo, (taps[taps.length - 1].time + .2) * 1000);
      demonstration.current = () => { clearTimeout(timer); cancel?.(); close(); };
    } catch { close(); }
  };

  const stop = useCallback(() => {
    const run = active.current;
    active.current = null;
    pulse.current?.cancel();
    run?.audio.close();
  }, []);

  const capture = (stamp: number) => {
    const run = active.current;
    if (!run || !Number.isFinite(run.startStamp)) return;
    const time = rhythmElapsed(stamp, run.startStamp);
    if (!acceptsRhythmTap(time, run.timing)) return;
    run.taps.push(time);
    const tap = compensatedRhythmTap(time, run.timing, run.delay);
    if (tap) liveTrack.current?.addTap(tap.time);
    pulse.current?.cancel();
    pulse.current = flash.current?.animate([{ opacity: .64 }, { opacity: 0 }], { duration: 145, easing: 'ease-out' }) ?? null;
  };

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      const run = active.current, target = event.target;
      if (!run || !Number.isFinite(run.startStamp) || event.defaultPrevented || event.isComposing ||
        event.code !== 'Space' && event.key !== ' ' || event.altKey || event.ctrlKey || event.metaKey) return;
      if (target instanceof Element && target !== pad.current &&
        target.closest('button, a, input, select, textarea, summary, [contenteditable], [role="button"]')) return;
      event.preventDefault();
      if (!event.repeat) capture(event.timeStamp);
    };
    const hide = () => {
      if (window.document.visibilityState === 'visible') return;
      stopDemo();
      if (!active.current) return;
      stop();
      setView(ready);
      setFailure(true);
    };
    window.addEventListener('keydown', keyDown);
    window.document.addEventListener('visibilitychange', hide);
    return () => {
      stop();
      window.removeEventListener('keydown', keyDown);
      window.document.removeEventListener('visibilitychange', hide);
    };
  }, [stop, stopDemo]);

  const start = async () => {
    practiceCue.cancel();
    stopDemo();
    const nextSpeed = speed;
    if (active.current) return;
    setFailure(false);
    let audio: RhythmAudioRun | undefined;
    const interrupt = () => {
      stop();
      setView(ready);
      setFailure(true);
    };
    try {
      const targets = timeline.targets.map(({ time, beatSeconds }) => ({ time: time / nextSpeed, beatSeconds: beatSeconds / nextSpeed }));
      const timing = lockRhythmTiming(nextSpeed, timeline.duration, targets);
      const period = timeline.countBeatSeconds / nextSpeed;
      const live = { timing, delay };
      audio = new RhythmAudioRun(interrupt);
      const { context } = audio;
      const run = { audio, ...live, targets,
        taps: [], startStamp: NaN, countDuration: timeline.countBeats * period };
      active.current = run;
      setTake(undefined);
      setManualShift(undefined);
      setReviewPick(undefined);
      result.reset();
      setAttempt(previous => previous + 1);
      setView({ ...ready, phase: 'loading', live });
      const startDelay = delay;
      const parts = playingBacking
        ? accompaniment.otherParts.map(notes => playbackNotesAtSpeed(notes, nextSpeed))
        : [];
      await audio.prepare(() => Promise.all([
        loadPracticeClicks(context), parts.length ? loadPracticeSoundFont() : null,
      ]), ([buffers, soundFont]) => {
        const choir = soundFont ? createChoirBacking(parts, timeline.duration / nextSpeed, soundFont, context.sampleRate) : null;
        const countStart = context.currentTime + .12;
        const startAt = countStart + run.countDuration;
        run.startStamp = run.audio.clockOrigin(startAt);
        // The count-in is audible even when the practice click is turned off.
        for (let beat = 0; beat < timeline.countBeats; beat++) {
          const accent = practiceBeatAccent(beat, timeline.countBeats, timeline.denominator);
          schedulePracticeClick(context, buffers[accent], countStart + beat * period);
        }
        if (metronome) run.audio.own(schedulePracticeClicks(context, buffers, startAt,
          timeline.clicks.map(click => ({ ...click, time: click.time / nextSpeed }))));
        if (choir) run.audio.own(scheduleChoirBacking(context, choir, startAt, context.destination, run.audio.interrupt));
        run.audio.animate(now => {
          const time = rhythmElapsed(now, run.startStamp);
          // Give an input already queued by the browser time to arrive. Its
          // event timestamp, not the delivery time, determines eligibility.
          if (time >= captureEnd(timing) + .05) {
            stop();
            const original = scoreRhythm(run.targets, run.taps, timing, startDelay);
            const completed: Take = {
              targets: run.targets, taps: run.taps, timing, delay: startDelay, original, delayMode, appliedShift: 0,
              setup: { id: crypto.randomUUID(), version: questionVersion, voiceId: voice.id, voiceName: selected.label.trim().slice(0, 240),
                speed: nextSpeed, metronome, backing: playingBacking },
            };
            setTake(delayMode === 'auto' ? autoAlignTake(completed) : completed);
            setView({ ...ready, phase: 'review' });
            result.complete();
            return;
          }
          const elapsed = Math.max(0, Math.min(timeline.duration, time * nextSpeed));
          const count = Math.max(0, Math.floor((time + run.countDuration) / period) + 1);
          liveTrack.current?.advance(time);
          setView(previous => time >= 0 ? { phase: 'tap', elapsed, count: 0, live } :
            previous.phase === 'count' && previous.count === count ? previous : { phase: 'count', elapsed: 0, count, live });
        });
      });
    } catch {
      if (audio) audio.interrupt();
      else interrupt();
    }
  };

  const { phase, elapsed, count } = view;
  const displayedSpeed = take?.timing.speed ?? speed;
  const clip = timeline.measures.find(item => item.visit === clipVisit);
  const inspecting = phase === 'review' && replayTime === null && picked !== undefined;
  const position = phase === 'review' ? Math.max(0, (replayTime ?? picked?.time ?? 0) * displayedSpeed) : elapsed;
  const measure = clip ?? timeline.measures.find(item => inspecting ? item.visit === picked.visit : position < item.end) ?? timeline.measures.at(-1)!;
  const selectedPoint = useMemo(() => {
    if (picked?.visit === measure.visit || phase !== 'review') return picked;
    return points?.find(point => point.visit === measure.visit && point.status !== 'onTime')
      ?? points?.find(point => point.visit === measure.visit);
  }, [picked, points, measure.visit, phase]);
  const replay = (visit?: number, restart = true, key?: string) => {
    if (!review || !take) return;
    const answer = selectedPartPlayback(scoreDocument, voice, timeline);
    if (!answer) { setFailure(true); return; }
    setFailure(false);
    const part = playbackNotesAtSpeed(answer, displayedSpeed);
    const bar = timeline.measures.find(item => item.visit === visit);
    setClipVisit(visit);
    if (!bar) {
      void play(review, timeline.duration / displayedSpeed, part, restart);
      return;
    }
    const start = Math.max(0, bar.start / displayedSpeed), end = bar.end / displayedSpeed;
    const selected = key ?? points?.find(point => point.visit === visit && point.status !== 'onTime')?.key
      ?? points?.find(point => point.visit === visit)?.key;
    if (selected) setReviewPick(previous => ({ key: selected, revision: (previous?.revision ?? 0) + 1 }));
    // An early downbeat belongs with its target even when it precedes the bar line.
    const taps = review.taps.filter(tap => tap.targetIndex !== undefined ? timeline.targets[tap.targetIndex].visit === visit
      : tap.time >= start && (tap.time < end || bar === timeline.measures.at(-1)));
    const notes = part.filter(note => note.start < end && note.end > start)
      .map(note => ({ ...note, start: Math.max(start, note.start), end: Math.min(end, note.end) }));
    void play({ ...review, taps }, end, notes, restart, { start, end });
  };
  const marks = useMemo<RhythmMark[] | undefined>(() => reviewView?.targets.map(({ key, visit, beatIndex, status }) => ({
    visit, beatIndex, status, selected: selectedPoint?.key === key,
  })), [reviewView, selectedPoint?.key]);

  const retry = () => {
    setClipVisit(undefined);
    stopReplay(true);
    setTake(undefined);
    setManualShift(undefined);
    result.reset();
    setFailure(false);
    setView(ready);
  };
  const closeAdjustment = () => {
    stopReplay(true);
    setManualShift(undefined);
    result.backToSheet();
  };
  const applyAdjustment = () => {
    if (take && shift !== take.appliedShift) setTake({ ...take, appliedShift: shift });
    closeAdjustment();
  };
  const cancel = () => { stop(); setView(ready); };
  const pointerTap = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault(); // Keep the current keyboard focus where the user placed it.
    capture(event.timeStamp);
  };
  const rankStatus = takeScore?.points === 0 ? t('rhythm.rankZero')
    : submissionStatus === 'failed' || submissionStatus === 'unconfirmed' ? t(`resultSheet.${submissionStatus}`)
    : undefined;
  const settle = () => { if (board?.open) board.close(); else result.dismiss(); };
  return <section className="challenge-run rhythm-run" data-phase={phase} data-adjusting={adjusting || undefined}
    data-reviewing={result.reviewing || undefined} data-replaying={playing || undefined}
    onKeyDown={event => {
      if (adjusting && event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        closeAdjustment();
      }
    }}>
    {adjusting && <PracticeAdjustmentHeader onBack={closeAdjustment} />}
    {take && takeScore && result.reviewing && <PracticeReviewSummary voice={selected.label}
      score={t('sight.takeScore', { score: formatScore(takeScore.points) })}
      detail={takeScore.taps.length ? t('rhythm.result', { hits: takeScore.counts.onTime, total: takeScore.targets.length }) : t('reviewPlayback.noTaps')}
      alignment={aligned ? defaultShift : alignment?.kind}
      status={takeScore.points ? rankStatus : undefined}
      onDetails={result.pending ? () => { stopReplay(true); setClipVisit(undefined); result.details(); } : undefined}
      onConfirm={result.pending && board && submission && navigator.onLine ? () => { confirm(); result.dismiss(); } : undefined} />}
    <ChallengeNotation reviewCursor={result.reviewing ? replayTime !== null : undefined} score={scoreDocument.score} voice={voice} melody={timeline} measure={measure}
      elapsed={position} positioned={phase === 'tap' || phase === 'review'} followRun={attempt + (reviewPick?.revision ?? 0)} attemptReset={attempt}
      bpm={Math.round(timeline.bpm * displayedSpeed * (beatGlyph[timeline.denominator] ? timeline.denominator / 4 : 1))}
      onReady={() => demonstrate()} onMeasure={phase === 'ready' ? demonstrate : result.reviewing ? index => {
        const visit = notationVisits(timeline.measures, measure.visit).get(index);
        if (visit !== undefined) replay(visit);
      } : undefined}
      tempoBeat={beatGlyph[timeline.denominator]} rhythm rhythmMarks={marks}
      rhythmInspection={inspecting ? `${measure.visit}:${reviewPick?.revision ?? 0}` : undefined} />
    <div className={phase === 'ready' ? 'challenge-controls challenge-setup rhythm-setup'
      : phase === 'review' ? 'rhythm-controls practice-review-controls' : 'rhythm-controls'}>
      {failure && <p role="alert" className="challenge-error">{t('rhythm.audioInterrupted')}</p>}
      {busy ? <>
        <div className="rhythm-transport">
          <span role="status">{phase === 'loading' ? t('sight.loading') : phase === 'count' ? t('rhythm.countIn') : t('rhythm.playing')}</span>
          {phase === 'count' && <div className="challenge-count" aria-hidden="true">
            {Array.from({ length: timeline.countBeats }, (_, index) => <span key={index} data-passed={index < count} />)}
          </div>}
          <button type="button" className="secondary-button" onClick={cancel}>
            <Square size={16} aria-hidden="true" />{t('rhythm.stop')}
          </button>
        </div>
        {view.live && <RhythmLiveTrack ref={liveTrack} timeline={timeline} {...view.live} />}
        <button ref={pad} type="button" className="primary-button rhythm-pad" onPointerDown={pointerTap}
          onClick={event => { if (event.detail === 0) capture(event.timeStamp); }}>
          <span ref={flash} className="rhythm-tap-flash" aria-hidden="true" />
          <Drum size={22} aria-hidden="true" />{t('rhythm.tap')} <kbd>{t('rhythm.space')}</kbd>
        </button>
      </> : <>
        {review && take && takeScore && reviewView && picked ? <>
          <RhythmReviewTrack review={reviewView} timeline={timeline} speed={take.timing.speed} playbackTime={replayTime}
            start={-Math.max(rhythmLatencyLimit / 1000, take.timing.opening?.window ?? 0)} end={take.timing.end}
            measure={measure} selected={selectedPoint ?? picked} onSelect={inspect}
            onPlay={result.reviewing ? replay : undefined} playing={playing} visitLabel={visitLabel} />
          <section className="practice-review-panel" aria-label={t('sight.review')} inert={result.sheet}>
            {adjusting && <div className="practice-adjustment-controls rhythm-review-adjustment">
              <div className="challenge-latency-controls" data-show-direction dir="ltr">
                <LatencyStepper value={shift} onChange={setManualShift}
                  min={initialDelay - rhythmLatencyLimit} max={initialDelay + rhythmLatencyLimit}
                  label={t('rhythm.adjustReplayAlignment')} sliderRef={shiftSlider} showDirection disabled={playing}
                  direction={shift === 0 ? t('sight.latency.zero') : t(shift > 0 ? 'rhythm.latencyLater' : 'rhythm.latencyEarlier', { ms: Math.abs(shift) })}
                  stepLabels={{ decrease: t('rhythm.shiftEarlier'), increase: t('rhythm.shiftLater') }} />
              </div>
              {shift !== defaultShift && <div className="rhythm-shift-actions">
                <button type="button" className="secondary-button" disabled={playing} onClick={() => {
                  setManualShift(defaultShift);
                  shiftSlider.current?.focus();
                }}>{t(aligned ? 'resultSheet.restore' : 'sight.latency.reset')}</button>
              </div>}
            </div>}
            <PracticeReviewActions reviewing={result.reviewing && !board} playing={playing} onRetry={retry}
              transport={result.reviewing ? { measure: visitLabel(measure.visit), single: !!clip, ended,
                paused: !playing && replayTime !== null, muted: !mix.answer && !mix.taps, rhythm: true,
                input: mix.taps, answer: mix.answer, setInput: taps => setMix(current => ({ ...current, taps })),
                setAnswer: answer => setMix(current => ({ ...current, answer })), bar: () => replay(measure.visit), full: () => replay() } : undefined}
              onDone={adjusting ? applyAdjustment : undefined} onReplay={() => {
                if (playing) stopReplay();
                else replay(clipVisit, false, selectedPoint?.key);
              }} />
          </section>
        </> : <>
          <div className="challenge-practice-controls">
            <ChallengePartControl label={t('sight.voice')} value={voice.id}
              options={voices.map(option => ({ id: option.voice.id, label: option.label }))}
              onChange={id => { stopDemo(); practiceCue.prepare(); selectVoice(id); }} />
            <ChallengeSpeedControl speed={speed} onChange={speed => { stopDemo(); setSpeed(speed); }} />
            <ChallengeAudioToggle icon={Timer} label={t('metronome')} pressed={metronome} onClick={() => setMetronome(!metronome)} />
            <ChallengeAudioToggle icon={UsersRound} label={t('sight.ensembleBacking')} pressed={playingBacking}
              disabled={!hasBacking} onClick={() => setBacking(!backing)} />
          </div>
          <button type="button" className="primary-button challenge-start" onClick={() => void start()}>
            <Play size={18} aria-hidden="true" />{t('rhythm.start')}
          </button>
        </>}
      </>}
    </div>
    <PracticeResultSheet open={result.sheet} returning={result.returning} board={board} voiceId={voice.id}
      attempt={submission ? { ...submission, status: submissionStatus ?? 'preview' } : undefined}
      grade={takeScore && { score: t('sight.takeScore', { score: formatScore(takeScore.points) }),
        detail: t('rhythm.result', { hits: takeScore.counts.onTime, total: takeScore.targets.length }),
        badges: <ScoreBadges rhythmBadge={rhythmBadgeForScore(takeScore)} size={26} />, status: rankStatus }}
      delay={take && picked && result.sheet ? {
        mode: take.delayMode, onMode: delayMode => setTake(current => current &&
          (delayMode === 'auto' ? autoAlignTake(current) : { ...current, delayMode })),
        alignment: aligned ? defaultShift : alignment?.kind,
        onAdjust: () => {
          setReviewPick(previous => previous?.key === picked.key ? previous : { key: picked.key, revision: 0 });
          result.adjust();
        },
      } : undefined}
      onDismiss={() => result.sheet ? result.complete() : settle()} onAcknowledge={() => {
        if (result.sheet && board && navigator.onLine) confirm();
        settle();
      }} />
  </section>;
}
