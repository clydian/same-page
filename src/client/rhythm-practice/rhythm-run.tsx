import { playbackAudioSession } from '@same-page/player/playback-audio-session';
import { Drum, Play, RotateCcw, SlidersHorizontal, Square, Timer, UsersRound } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useImperativeHandle, useMemo, useRef, useState, type PointerEvent, type Ref } from 'react';
import { useAppLocale, useMessages } from '../../i18n';
import { rhythmLatencyLimit, type RhythmResultSubmission } from '../../shared/rhythm-results';
import { FeedbackMessage } from '../components/feedback-message';
import { useFeedbackMessage } from '../components/use-feedback-message';
import { loadPracticeClicks, practiceBeatAccent, schedulePracticeClick, schedulePracticeClicks } from '../playback/practice-metronome';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { ChallengeNotation } from '../sight-singing/challenge-notation';
import { LatencyStepper } from '../sight-singing/challenge-latency-setting';
import { ChallengeAudioToggle, ChallengePartControl, ChallengeSpeedControl, type ChallengeSpeed } from '../sight-singing/challenge-setup-controls';
import { useSightSingingScoreFormat } from '../sight-singing/format-score';
import { RhythmLiveTrack, type RhythmLiveTrackHandle } from './live-track';
import { rhythmReviewPoints, rhythmTapKey, rhythmTargetKey, rhythmVisitAt } from './review-points';
import { RhythmReviewTrack } from './review-track';
import { audioClockOrigin, useRhythmReplay } from './replay';
import { createChoirBacking, scheduleChoirBacking } from '../sight-singing/choir-backing';
import { otherPartsPlayback, playbackNotesAtSpeed, selectedPartPlayback, type MelodyScore, type MelodyVoice } from '../sight-singing/melody';
import type { RhythmMark } from './review-marks';
import { acceptsRhythmTap, captureEnd, compensatedRhythmTap, lockRhythmTiming, rhythmElapsed, scoreRhythm, type RhythmRunTiming, type RhythmScore, type RhythmTargetTiming } from './scoring';
import { alignRhythmTake, hasAlignmentCoverage, type TakeAlignment } from './take-alignment';
import type { RhythmTimeline } from './timeline';
import './rhythm-run.css';

export type RhythmOption = { voice: MelodyVoice; timeline: RhythmTimeline; label: string };
export type RhythmResult = { finish: () => void };
type Run = {
  context: AudioContext; timing: RhythmRunTiming; delay: number; targets: RhythmTargetTiming[]; taps: number[];
  startStamp: number; countDuration: number; frame?: number; stopClicks?: () => void; stopBacking?: () => void;
};
type Phase = 'ready' | 'loading' | 'count' | 'tap' | 'review';
type View = { phase: Phase; elapsed: number; count: number; live?: Pick<Run, 'timing' | 'delay'> };
type Take = Pick<Run, 'targets' | 'taps' | 'timing' | 'delay'> & { original: RhythmScore };
type PendingRank = { original: RhythmResultSubmission; aligned?: RhythmResultSubmission };

const ready: View = { phase: 'ready', elapsed: 0, count: 0 };
const deviations = ['early', 'late', 'missed', 'extra'] as const;
const beatGlyph: Partial<Record<number, string>> = { 2: '𝅗𝅥', 4: '♩', 8: '♪', 16: '𝅘𝅥𝅯' };

export function RhythmRun({ document: scoreDocument, selected, voices, selectVoice, visitLabel, delay, settingsOpen,
  questionVersion, onScored, onAudioBusy, ref }: {
  document: MelodyScore; selected: RhythmOption; voices: RhythmOption[]; selectVoice: (id: string) => void;
  visitLabel: (index: number) => string; delay: number; settingsOpen: boolean; questionVersion: number;
  onScored: (attempt: RhythmResultSubmission) => void; onAudioBusy: (busy: boolean) => void; ref: Ref<RhythmResult>;
}) {
  const t = useMessages('practice');
  const { locale } = useAppLocale();
  const formatScore = useSightSingingScoreFormat();
  const { timeline, voice } = selected;
  const active = useRef<Run>(null);
  const pad = useRef<HTMLButtonElement>(null);
  const liveTrack = useRef<RhythmLiveTrackHandle>(null);
  const flash = useRef<HTMLSpanElement>(null), pulse = useRef<Animation>(null);
  const [view, setView] = useState<View>(ready);
  const [take, setTake] = useState<Take>();
  const [alignment, setAlignment] = useState<Extract<TakeAlignment, { kind: 'aligned' }>>();
  const [manualShift, setManualShift] = useState<number>();
  const alignmentFeedback = useFeedbackMessage();
  const [rankFinalized, setRankFinalized] = useState(false);
  const pendingRank = useRef<PendingRank>(null);
  const [adjusting, setAdjusting] = useState(false);
  const shiftSlider = useRef<HTMLInputElement>(null);
  const returnDelayFocus = useRef(false);
  const focusDelayTrigger = useCallback((button: HTMLButtonElement | null) => {
    if (!button || !returnDelayFocus.current) return;
    returnDelayFocus.current = false;
    button.focus({ preventScroll: true });
  }, []);
  const focusAdjustment = useCallback((panel: HTMLDivElement | null) => panel?.focus({ preventScroll: true }), []);
  // A positive shift moves a tap later. Scoring continues to subtract the
  // effective compensation from the raw timestamp.
  const initialDelay = take?.delay ?? delay;
  const shift = manualShift ?? initialDelay - (alignment?.delay ?? delay);
  const effectiveDelay = initialDelay - shift;
  const review = useMemo(() => {
    if (!take) return;
    if (alignment?.delay === effectiveDelay) return alignment.score;
    return effectiveDelay === take.delay ? take.original : scoreRhythm(take.targets, take.taps, take.timing, effectiveDelay);
  }, [take, alignment, effectiveDelay]);
  const finish = (showFinalized = true) => {
    const pending = pendingRank.current;
    if (!pending) return;
    pendingRank.current = null;
    if (showFinalized) setRankFinalized(true);
    const result = pending.aligned ?? pending.original;
    if (result.score > 0) onScored(result);
  };
  useImperativeHandle(ref, () => ({ finish }));
  const finishOnExit = useEffectEvent(finish);
  useEffect(() => {
    const hide = () => finishOnExit();
    window.addEventListener('pagehide', hide);
    return () => { window.removeEventListener('pagehide', hide); finishOnExit(false); };
  }, []);
  const [reviewPick, setReviewPick] = useState<{ key: string; revision: number }>();
  const [speed, setSpeed] = useState<ChallengeSpeed>(1);
  const [metronome, setMetronome] = useState(true);
  const [backing, setBacking] = useState(false);
  const [audioSession] = useState(() => playbackAudioSession());
  const accompaniment = useMemo(() => otherPartsPlayback(scoreDocument, voice, timeline), [scoreDocument, voice, timeline]);
  const hasBacking = !accompaniment.unavailable && accompaniment.otherParts.length > 0;
  const playingBacking = backing && hasBacking;
  const ranked = speed === 1 && metronome && !playingBacking;
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState(false);
  const { time: replayTime, playing, stop: stopReplay, toggle: toggleReplay } = useRhythmReplay(() => setFailure(true));
  const points = useMemo(() => review && take ? rhythmReviewPoints(review, timeline, take.timing.speed) : [], [review, take, timeline]);
  const selectedPoint = points.find(point => point.key === reviewPick?.key) ?? points.find(point => point.status !== 'onTime') ?? points[0];
  const inspect = useCallback((key: string) => {
    stopReplay(true);
    setReviewPick(previous => ({ key, revision: (previous?.revision ?? 0) + 1 }));
  }, [stopReplay]);
  useEffect(() => { stopReplay(true); }, [effectiveDelay, stopReplay]);
  useEffect(() => { if (settingsOpen) stopReplay(true); }, [settingsOpen, stopReplay]);
  const busy = view.phase === 'count' || view.phase === 'tap' || view.phase === 'loading';
  useEffect(() => { onAudioBusy(busy); return () => onAudioBusy(false); }, [busy, onAudioBusy]);

  const stop = useCallback(() => {
    const run = active.current;
    active.current = null;
    pulse.current?.cancel();
    audioSession.release();
    if (!run) return;
    if (run.frame !== undefined) cancelAnimationFrame(run.frame);
    run.stopClicks?.();
    run.stopBacking?.();
    if (run.context.state !== 'closed') void run.context.close().catch(() => undefined);
  }, [audioSession]);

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
      if (window.document.visibilityState === 'visible' || !active.current) return;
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
  }, [stop]);

  const start = async () => {
    const nextSpeed = speed;
    if (active.current) return;
    setFailure(false);
    let run: Run | undefined;
    try {
      audioSession.request();
      const context = new AudioContext();
      const targets = timeline.targets.map(({ time, beatSeconds }) => ({ time: time / nextSpeed, beatSeconds: beatSeconds / nextSpeed }));
      const timing = lockRhythmTiming(nextSpeed, timeline.duration, targets);
      const period = timeline.countBeatSeconds / nextSpeed;
      const live = { timing, delay };
      run = { context, ...live, targets,
        taps: [], startStamp: NaN, countDuration: timeline.countBeats * period };
      active.current = run;
      const current = run;
      setTake(undefined);
      setAlignment(undefined);
      setManualShift(undefined);
      setRankFinalized(false);
      setReviewPick(undefined);
      setAdjusting(false);
      setAttempt(previous => previous + 1);
      setView({ ...ready, phase: 'loading', live });
      const startDelay = delay;
      const parts = playingBacking
        ? accompaniment.otherParts.map(notes => playbackNotesAtSpeed(notes, nextSpeed))
        : [];
      const [, buffers, soundFont] = await Promise.all([
        context.resume(), loadPracticeClicks(context), parts.length ? loadPracticeSoundFont() : null,
      ]);
      if (active.current !== run) return;
      if (context.state !== 'running') throw new Error('rhythm_audio_unavailable');
      const choir = soundFont ? createChoirBacking(parts, timeline.duration / nextSpeed, soundFont, context.sampleRate) : null;
      const interrupt = () => {
        if (active.current !== current) return;
        stop();
        setView(ready);
        setFailure(true);
      };
      context.addEventListener('statechange', () => { if (context.state !== 'running') interrupt(); });
      const countStart = context.currentTime + .12;
      const startAt = countStart + run.countDuration;
      run.startStamp = audioClockOrigin(context, startAt);
      // The count-in is audible even when the practice click is turned off.
      for (let beat = 0; beat < timeline.countBeats; beat++) {
        const accent = practiceBeatAccent(beat, timeline.countBeats, timeline.denominator);
        schedulePracticeClick(context, buffers[accent], countStart + beat * period);
      }
      if (metronome) run.stopClicks = schedulePracticeClicks(context, buffers, startAt,
        timeline.clicks.map(click => ({ ...click, time: click.time / nextSpeed })));
      if (choir) run.stopBacking = scheduleChoirBacking(context, choir, startAt, context.destination, interrupt);
      if (active.current !== current) return;
      const update = (now: number) => {
        if (active.current !== current) return;
        const time = rhythmElapsed(now, current.startStamp);
        // Give an input already queued by the browser time to arrive. Its
        // event timestamp, not the delivery time, determines eligibility.
        if (time >= captureEnd(timing) + .05) {
          stop();
          const original = scoreRhythm(current.targets, current.taps, timing, startDelay);
          setTake({ targets: current.targets, taps: current.taps, timing, delay: startDelay, original });
          if (ranked) {
            const attempt: RhythmResultSubmission = { id: crypto.randomUUID(), version: questionVersion, score: original.points,
              voiceId: voice.id, voiceName: selected.label.trim().slice(0, 240), speed: 1, delay: startDelay, metronome: true, backing: false };
            if (hasAlignmentCoverage(original)) pendingRank.current = { original: attempt };
            else if (attempt.score > 0) onScored(attempt);
          }
          setView({ ...ready, phase: 'review' });
          return;
        }
        const elapsed = Math.max(0, Math.min(timeline.duration, time * nextSpeed));
        const count = Math.max(0, Math.floor((time + current.countDuration) / period) + 1);
        liveTrack.current?.advance(time);
        setView(previous => time >= 0 ? { phase: 'tap', elapsed, count: 0, live } :
          previous.phase === 'count' && previous.count === count ? previous : { phase: 'count', elapsed: 0, count, live });
        current.frame = requestAnimationFrame(update);
      };
      run.frame = requestAnimationFrame(update);
    } catch {
      if (run && active.current !== run) return;
      stop();
      setFailure(true);
      setView(ready);
    }
  };

  const marks = useMemo<RhythmMark[] | undefined>(() => {
    if (!review || !take) return;
    const { timing } = take;
    return [...review.targets.map(({ time, status }, index) => ({
      ...timeline.targets[index], status, time: time * timing.speed, selected: selectedPoint?.key === rhythmTargetKey(index),
    })), ...review.taps.map(({ time, status, targetIndex }, index) => {
      const at = Math.min(timeline.duration, Math.max(0, time * timing.speed));
      return { time: at, visit: rhythmVisitAt(timeline, at), status, selected: selectedPoint?.key === rhythmTapKey(index, targetIndex) };
    })];
  }, [review, take, timeline, selectedPoint?.key]);

  const { phase, elapsed, count } = view;
  const displayedSpeed = take?.timing.speed ?? speed;
  const inspecting = phase === 'review' && replayTime === null && selectedPoint !== undefined;
  const position = phase === 'review' ? Math.max(0, (replayTime ?? selectedPoint?.time ?? 0) * displayedSpeed) : elapsed;
  const measure = timeline.measures.find(item => inspecting ? item.visit === selectedPoint.visit : position < item.end) ?? timeline.measures.at(-1)!;
  const retry = () => {
    finish();
    stopReplay(true);
    setTake(undefined);
    setAlignment(undefined);
    setManualShift(undefined);
    alignmentFeedback.dismiss();
    setAdjusting(false);
    setFailure(false);
    setView(ready);
  };
  const chooseAlignment = (next?: typeof alignment) => {
    const pending = pendingRank.current;
    if (pending) pending.aligned = next ? { ...pending.original, delay: next.delay, score: next.score.points } : undefined;
    setAlignment(next);
    setManualShift(undefined);
  };
  const align = (take: Take) => {
    alignmentFeedback.dismiss();
    if (alignment) { chooseAlignment(); return; }
    const next = alignRhythmTake(take.targets, take.taps, take.timing, take.delay, take.original);
    if (next.kind === 'aligned') chooseAlignment(next);
    else alignmentFeedback.setMessage(t(`rhythm.alignment.${next.kind}`), { duration: 5000 });
  };
  const adjustShift = (value: number) => {
    alignmentFeedback.dismiss();
    setManualShift(value);
  };
  const done = () => {
    finish();
    alignmentFeedback.dismiss();
    returnDelayFocus.current = true;
    setAdjusting(false);
  };
  const cancel = () => { stop(); setView(ready); };
  const pointerTap = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault(); // Keep the current keyboard focus where the user placed it.
    capture(event.timeStamp);
  };
  return <section className="challenge-run rhythm-run" data-phase={phase}>
    {review && <div className="rhythm-result-heading">
      <strong>{t('sight.takeScore', { score: formatScore(review.points) })}</strong>
      <span>{t('rhythm.result', { hits: review.counts.onTime, total: timeline.targets.length })}</span>
      {deviations.some(status => review.counts[status] > 0) && <ul className="rhythm-counts" role="list">
        {deviations.filter(status => review.counts[status] > 0).map(status =>
          <li key={status} data-status={status}><i className="rhythm-glyph" aria-hidden="true" />{t(`rhythm.${status}`)} <b>{review.counts[status]}</b></li>)}
      </ul>}
    </div>}
    <ChallengeNotation score={scoreDocument.score} voice={voice} melody={timeline} measure={measure}
      elapsed={position} positioned={phase === 'tap' || phase === 'review'} followRun={attempt} attemptReset={attempt}
      bpm={Math.round(timeline.bpm * displayedSpeed * (beatGlyph[timeline.denominator] ? timeline.denominator / 4 : 1))}
      tempoBeat={beatGlyph[timeline.denominator]} rhythm rhythmMarks={marks}
      rhythmInspection={inspecting ? `${selectedPoint.key}:${reviewPick?.revision ?? 0}` : undefined} />
    <div className={phase === 'ready' ? 'challenge-controls challenge-setup rhythm-setup' : 'rhythm-controls'}>
      {failure && <p role="alert" className="challenge-error">{t('rhythm.audioInterrupted')}</p>}
      {busy ? <>
        <div className="rhythm-transport">
          <span role="status">{phase === 'loading' ? t('sight.loading') : phase === 'count' ? t('rhythm.countIn') : t('rhythm.playing')}</span>
          {phase === 'count' && <div className="challenge-count" aria-hidden="true">
            {Array.from({ length: timeline.countBeats }, (_, index) => <span key={index} data-passed={index < count} />)}
          </div>}
          <button type="button" className="icon-button" aria-label={t('rhythm.stop')} onClick={cancel}><Square size={17} aria-hidden="true" /></button>
        </div>
        {view.live && <RhythmLiveTrack ref={liveTrack} timeline={timeline} {...view.live} />}
        <button ref={pad} type="button" className="primary-button rhythm-pad" onPointerDown={pointerTap}
          onClick={event => { if (event.detail === 0) capture(event.timeStamp); }}>
          <span ref={flash} className="rhythm-tap-flash" aria-hidden="true" />
          <Drum size={22} aria-hidden="true" />{t('rhythm.tap')} <kbd>{t('rhythm.space')}</kbd>
        </button>
      </> : <>
        {review && take && selectedPoint ? <>
          <RhythmReviewTrack score={review} timeline={timeline} speed={take.timing.speed} playbackTime={replayTime}
            start={-Math.max(rhythmLatencyLimit / 1000, take.timing.opening?.window ?? 0)} end={take.timing.end}
            points={points} selected={selectedPoint} onSelect={inspect} visitLabel={visitLabel} />
          {adjusting && !settingsOpen && <div ref={focusAdjustment} className="rhythm-review-adjustment" tabIndex={-1}
            role="group" aria-label={t('rhythm.tapShift')}>
            <div className="challenge-latency-controls" data-show-direction dir="ltr">
              <LatencyStepper value={shift} onChange={adjustShift}
                min={initialDelay - rhythmLatencyLimit} max={initialDelay + rhythmLatencyLimit}
                label={t('rhythm.tapShift')} sliderRef={shiftSlider} showDirection
                direction={shift === 0 ? t('sight.latency.zero') : t(shift > 0 ? 'rhythm.latencyLater' : 'rhythm.latencyEarlier', { ms: Math.abs(shift) })}
                displayValue={t('rhythm.milliseconds', { ms: new Intl.NumberFormat(locale, { signDisplay: 'exceptZero' }).format(shift) })}
                stepLabels={{ decrease: t('rhythm.shiftEarlier'), increase: t('rhythm.shiftLater') }} />
              <div className="rhythm-shift-directions" aria-hidden="true">
                <span>← {t('rhythm.shiftEarlier')}</span><span>{t('rhythm.shiftLater')} →</span>
              </div>
            </div>
            <div className="rhythm-shift-actions">
              {!rankFinalized && <button type="button" className="secondary-button" onClick={() => align(take)}>
                {t(alignment ? 'rhythm.alignment.undo' : 'rhythm.alignment.apply')}
              </button>}
              {shift !== 0 && <button type="button" className="secondary-button" onClick={() => {
                adjustShift(0);
                shiftSlider.current?.focus();
              }}>{t('sight.latency.reset')}</button>}
            </div>
            {alignment && effectiveDelay !== alignment.delay &&
              <p className="rhythm-shift-preview">{t('rhythm.shiftReviewOnly')}</p>}
          </div>}
          <FeedbackMessage feedback={alignmentFeedback} />
          <div className="rhythm-actions" data-adjusting={adjusting || undefined}>
            {adjusting && <button type="button" className="primary-button" onClick={done}>{t('sight.latency.done')}</button>}
            <button type="button" className={`${adjusting ? 'secondary-button' : 'primary-button'} challenge-review-play`} onClick={() => {
              setFailure(false);
              const answer = selectedPartPlayback(scoreDocument, voice, timeline);
              if (!answer) { setFailure(true); return; }
              void toggleReplay(review, timeline.duration / take.timing.speed, playbackNotesAtSpeed(answer, take.timing.speed));
            }}>
              {playing ? <Square size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
              {t(playing ? 'sight.stopReplay' : 'sight.latency.listen')}
            </button>
            {!adjusting && <button type="button" className="secondary-button" onClick={retry}>
              <RotateCcw size={17} aria-hidden="true" />{t('sight.retry')}
            </button>}
            {!adjusting && <button ref={focusDelayTrigger} type="button" className="secondary-button rhythm-adjust-button" aria-label={t('rhythm.tapShift')}
              title={t('rhythm.tapShift')} onClick={() => {
                stopReplay(true);
                setReviewPick(previous => previous?.key === selectedPoint.key ? previous : { key: selectedPoint.key, revision: 0 });
                setAdjusting(true);
              }}><SlidersHorizontal size={17} aria-hidden="true" /><span>{t('rhythm.tapShift')}</span></button>}
          </div>
        </> : <>
          <div className="challenge-practice-controls">
            <ChallengePartControl label={t('sight.voice')} value={voice.id}
              options={voices.map(option => ({ id: option.voice.id, label: option.label }))}
              onChange={selectVoice} />
            <ChallengeSpeedControl speed={speed} onChange={setSpeed} />
            <ChallengeAudioToggle icon={Timer} label={t('metronome')} pressed={metronome} onClick={() => setMetronome(!metronome)} />
            <ChallengeAudioToggle icon={UsersRound} label={t('sight.ensembleBacking')} pressed={playingBacking}
              disabled={!hasBacking} onClick={() => setBacking(!backing)} />
          </div>
          <button type="button" className="primary-button challenge-start" onClick={() => void start()}>
            <Play size={18} aria-hidden="true" />{t('rhythm.start')}
          </button>
        </>}
      </>}
      {!busy && !ranked && <details className="rhythm-summary rhythm-ranking-status">
        <summary>{t('rhythm.practiceOnly')}</summary>
        <p>{t('rhythm.boardRules')}</p>
      </details>}
    </div>
  </section>;
}
