import { playbackAudioSession } from '@same-page/player/playback-audio-session';
import { Drum, Play, RotateCcw, SlidersHorizontal, Square, Timer, UsersRound, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useAppLocale, useMessages } from '../../i18n';
import { rhythmLatencyLimit, type RhythmResultSubmission } from '../../shared/rhythm-results';
import { loadPracticeClicks, practiceBeatAccent, schedulePracticeClick, schedulePracticeClicks } from '../playback/practice-metronome';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { ChallengeNotation } from '../sight-singing/challenge-notation';
import { LatencyStepper } from '../playback/practice-delay-controls';
import { PracticeReviewPlay } from '../playback/practice-review-play';
import { ChallengeAudioToggle, ChallengePartControl, ChallengeSpeedControl, type ChallengeSpeed } from '../sight-singing/challenge-setup-controls';
import { useSightSingingScoreFormat } from '../sight-singing/format-score';
import { RhythmLiveTrack, type RhythmLiveTrackHandle } from './live-track';
import { buildRhythmReview } from './review-points';
import { RhythmReviewTrack } from './review-track';
import { audioClockOrigin, useRhythmReplay } from './replay';
import { createChoirBacking, scheduleChoirBacking } from '../sight-singing/choir-backing';
import { otherPartsPlayback, playbackNotesAtSpeed, selectedPartPlayback, type MelodyScore, type MelodyVoice } from '../sight-singing/melody';
import type { RhythmMark } from './review-marks';
import { acceptsRhythmTap, captureEnd, compensatedRhythmTap, lockRhythmTiming, rhythmElapsed, scoreRhythm, type RhythmRunTiming, type RhythmScore, type RhythmTargetTiming } from './scoring';
import type { RhythmDelayMode } from './latency';
import { alignRhythmTake, type TakeAlignment } from './take-alignment';
import type { RhythmTimeline } from './timeline';
import './rhythm-run.css';

export type RhythmOption = { voice: MelodyVoice; timeline: RhythmTimeline; label: string };
type Run = {
  context: AudioContext; timing: RhythmRunTiming; delay: number; targets: RhythmTargetTiming[]; taps: number[];
  startStamp: number; countDuration: number; frame?: number; stopClicks?: () => void; stopBacking?: () => void;
};
type Phase = 'ready' | 'loading' | 'count' | 'tap' | 'review';
type View = { phase: Phase; elapsed: number; count: number; live?: Pick<Run, 'timing' | 'delay'> };
type Take = Pick<Run, 'targets' | 'taps' | 'timing' | 'delay'> & {
  original: RhythmScore; aligned?: Extract<TakeAlignment, { kind: 'aligned' }>;
};

const ready: View = { phase: 'ready', elapsed: 0, count: 0 };
const deviations = ['early', 'late', 'missed', 'extra'] as const;
const beatGlyph: Partial<Record<number, string>> = { 2: '𝅗𝅥', 4: '♩', 8: '♪', 16: '𝅘𝅥𝅯' };

export function RhythmRun({ document: scoreDocument, selected, voices, selectVoice, visitLabel, delay, delayMode, settingsOpen,
  questionVersion, onScored, onAudioBusy }: {
  document: MelodyScore; selected: RhythmOption; voices: RhythmOption[]; selectVoice: (id: string) => void;
  visitLabel: (index: number) => string; delay: number; delayMode: RhythmDelayMode; settingsOpen: boolean; questionVersion: number;
  onScored: (attempt: RhythmResultSubmission) => void; onAudioBusy: (busy: boolean) => void;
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
  const [manualShift, setManualShift] = useState<number>();
  const [adjusting, setAdjusting] = useState(false);
  const delayStatusId = useId();
  const beforeAdjustment = useRef<number | undefined>(undefined);
  const shiftSlider = useRef<HTMLInputElement>(null);
  const replayControl = useRef<HTMLButtonElement>(null);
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
  const defaultShift = take?.aligned ? initialDelay - take.aligned.delay : 0;
  const shift = manualShift ?? defaultShift;
  const autoAligned = Boolean(take?.aligned && shift === defaultShift);
  const shiftLabel = useMemo(() => new Intl.NumberFormat(locale, { signDisplay: 'exceptZero' }).format(shift), [locale, shift]);
  const displayShift = t('rhythm.milliseconds', { ms: shiftLabel });
  const delayStatus = autoAligned ? t('rhythm.autoAligned') : shift !== defaultShift ? displayShift : undefined;
  const effectiveDelay = initialDelay - shift;
  const review = useMemo(() => {
    if (!take) return;
    if (take.aligned?.delay === effectiveDelay) return take.aligned.score;
    return effectiveDelay === take.delay ? take.original : scoreRhythm(take.targets, take.taps, take.timing, effectiveDelay);
  }, [take, effectiveDelay]);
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
  const reviewView = useMemo(() => review && take ? buildRhythmReview(review, timeline, take.timing.speed) : null, [review, take, timeline]);
  const points = reviewView?.points;
  const selectedPoint = points?.find(point => point.key === reviewPick?.key) ?? points?.find(point => point.status !== 'onTime') ?? points?.[0];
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
      setManualShift(undefined);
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
          const candidate = delayMode === 'auto' ? alignRhythmTake(current.targets, current.taps, timing, startDelay, original) : undefined;
          const aligned = candidate?.kind === 'aligned' ? candidate : undefined;
          setTake({ targets: current.targets, taps: current.taps, timing, delay: startDelay, original, aligned });
          const result = aligned?.score ?? original;
          if (ranked && result.points > 0) {
            onScored({ id: crypto.randomUUID(), version: questionVersion, score: result.points, voiceId: voice.id,
              voiceName: selected.label.trim().slice(0, 240), speed: 1, delay: aligned?.delay ?? startDelay, metronome: true, backing: false });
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

  const marks = useMemo<RhythmMark[] | undefined>(() => reviewView?.targets.map(({ key, visit, beatIndex, status }) => ({
    visit, beatIndex, status, selected: selectedPoint?.key === key,
  })), [reviewView, selectedPoint?.key]);

  const { phase, elapsed, count } = view;
  const displayedSpeed = take?.timing.speed ?? speed;
  const inspecting = phase === 'review' && replayTime === null && selectedPoint !== undefined;
  const position = phase === 'review' ? Math.max(0, (replayTime ?? selectedPoint?.time ?? 0) * displayedSpeed) : elapsed;
  const measure = timeline.measures.find(item => inspecting ? item.visit === selectedPoint.visit : position < item.end) ?? timeline.measures.at(-1)!;
  const retry = () => {
    stopReplay(true);
    setTake(undefined);
    setManualShift(undefined);
    setAdjusting(false);
    setFailure(false);
    setView(ready);
  };
  const done = () => {
    if (playing) replayControl.current?.focus({ preventScroll: true });
    else returnDelayFocus.current = true;
    setAdjusting(false);
  };
  const cancelAdjustment = () => {
    stopReplay(true);
    setManualShift(beforeAdjustment.current);
    returnDelayFocus.current = true;
    setAdjusting(false);
  };
  const cancel = () => { stop(); setView(ready); };
  const pointerTap = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault(); // Keep the current keyboard focus where the user placed it.
    capture(event.timeStamp);
  };
  return <section className="challenge-run rhythm-run" data-phase={phase} data-adjusting={adjusting || undefined} data-replay-active={playing || undefined}
    onKeyDown={event => {
      if (adjusting && !settingsOpen && event.key === 'Escape' && !event.defaultPrevented) cancelAdjustment();
    }}>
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
        {review && take && reviewView && selectedPoint ? <>
          <RhythmReviewTrack review={reviewView} timeline={timeline} speed={take.timing.speed} playbackTime={replayTime}
            start={-Math.max(rhythmLatencyLimit / 1000, take.timing.opening?.window ?? 0)} end={take.timing.end}
            selected={selectedPoint} onSelect={inspect} visitLabel={visitLabel} />
          <section className="practice-review-panel" aria-label={t('sight.review')}>
            <div className="practice-review-summary">
              <div className="rhythm-result-heading">
                <div className="rhythm-result-score">
                  <strong>{t('sight.takeScore', { score: formatScore(review.points) })}</strong>
                  <span>{t('rhythm.result', { hits: review.counts.onTime, total: timeline.targets.length })}</span>
                </div>
                {deviations.some(status => review.counts[status] > 0) && <ul className="rhythm-counts" role="list">
                  {deviations.filter(status => review.counts[status] > 0).map(status =>
                    <li key={status} data-status={status}><i className="rhythm-glyph" aria-hidden="true" />{t(`rhythm.${status}`)} <b>{review.counts[status]}</b></li>)}
                </ul>}
              </div>
              {!adjusting && <button ref={focusDelayTrigger} type="button" className="practice-delay-trigger rhythm-adjust-button rhythm-delay-notice"
                aria-labelledby={`${delayStatusId}-label`} aria-describedby={delayStatus ? delayStatusId : undefined} onClick={() => {
                  stopReplay(true);
                  beforeAdjustment.current = manualShift;
                  setReviewPick(previous => previous?.key === selectedPoint.key ? previous : { key: selectedPoint.key, revision: 0 });
                  setAdjusting(true);
                }}><SlidersHorizontal size={15} aria-hidden="true" /><span>
                  <span id={`${delayStatusId}-label`}>{t('sight.latency.problem')}</span>
                  {delayStatus && <small id={delayStatusId} className="practice-delay-status">{delayStatus}</small>}
                </span></button>}
            </div>
            {adjusting && !settingsOpen && <div ref={focusAdjustment} className="rhythm-review-adjustment" tabIndex={-1}
              role="group" aria-label={t('sight.latency.adjust')}>
              <div className="challenge-latency-heading">
                <h2>{t('sight.latency.adjust')}</h2>
                {autoAligned && <span className="practice-delay-status rhythm-delay-notice">{t('rhythm.autoAligned')}</span>}
                <button type="button" className="icon-button" aria-label={t('cancel')} onClick={cancelAdjustment}><X size={18} aria-hidden="true" /></button>
              </div>
              <div className="challenge-latency-controls" data-show-direction dir="ltr">
                <LatencyStepper value={shift} onChange={setManualShift}
                  min={initialDelay - rhythmLatencyLimit} max={initialDelay + rhythmLatencyLimit}
                  label={t('sight.latency.adjust')} sliderRef={shiftSlider} disabled={playing} showDirection
                  direction={shift === 0 ? t('sight.latency.zero') : t(shift > 0 ? 'rhythm.latencyLater' : 'rhythm.latencyEarlier', { ms: Math.abs(shift) })}
                  displayValue={displayShift}
                  stepLabels={{ decrease: t('rhythm.shiftEarlier'), increase: t('rhythm.shiftLater') }} />
                <div className="rhythm-shift-directions" aria-hidden="true">
                  <span>← {t('rhythm.shiftEarlier')}</span><span>{t('rhythm.shiftLater')} →</span>
                </div>
              </div>
              {shift !== defaultShift && <div className="rhythm-shift-actions">
                <button type="button" className="secondary-button" disabled={playing} onClick={() => {
                  setManualShift(undefined);
                  shiftSlider.current?.focus();
                }}>{t(take.aligned ? 'rhythm.restoreAuto' : 'sight.latency.reset')}</button>
                <small className="rhythm-shift-preview rhythm-delay-notice">{t('rhythm.shiftReviewOnly')}</small>
              </div>}
            </div>}
            <div className="practice-review-actions">
              <PracticeReviewPlay ref={replayControl} playing={playing} secondary={adjusting} onClick={() => {
                setFailure(false);
                const answer = selectedPartPlayback(scoreDocument, voice, timeline);
                if (!answer) { setFailure(true); return; }
                void toggleReplay(review, timeline.duration / take.timing.speed, playbackNotesAtSpeed(answer, take.timing.speed));
              }} />
              {adjusting ? <button type="button" className="primary-button" onClick={done}>{t('sight.latency.done')}</button>
              : <button type="button" className="secondary-button" onClick={retry}>
                <RotateCcw size={17} aria-hidden="true" />{t('sight.retry')}
              </button>}
            </div>
          </section>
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
    </div>
  </section>;
}
