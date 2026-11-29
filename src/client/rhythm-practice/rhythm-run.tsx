import { playbackAudioSession } from '@same-page/player/playback-audio-session';
import { Drum, Play, RotateCcw, Square, Timer, UsersRound } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { useMessages } from '../../i18n';
import type { RhythmResultSubmission } from '../../shared/rhythm-results';
import { loadPracticeClicks, practiceBeatAccent, schedulePracticeClick, schedulePracticeClicks } from '../playback/practice-metronome';
import { loadPracticeSoundFont } from '../playback/practice-soundfont';
import { ChallengeNotation } from '../sight-singing/challenge-notation';
import { ChallengeAudioToggle, ChallengePartControl, ChallengeSpeedControl, type ChallengeSpeed } from '../sight-singing/challenge-setup-controls';
import { useSightSingingScoreFormat } from '../sight-singing/format-score';
import { RhythmLatencyControls } from './latency-controls';
import { RhythmReviewTrack } from './review-track';
import { audioClockOrigin, useRhythmReplay } from './replay';
import { createChoirBacking, scheduleChoirBacking } from '../sight-singing/choir-backing';
import { otherPartsPlayback, playbackNotesAtSpeed, type MelodyScore, type MelodyVoice } from '../sight-singing/melody';
import type { RhythmMark } from './review-marks';
import { acceptsRhythmTap, captureEnd, lockRhythmTiming, rhythmElapsed, scoreRhythm, type RhythmRunTiming, type RhythmTargetTiming } from './scoring';
import type { RhythmTimeline } from './timeline';
import './rhythm-run.css';

export type RhythmOption = { voice: MelodyVoice; timeline: RhythmTimeline; label: string };
type Run = {
  context: AudioContext; timing: RhythmRunTiming; targets: RhythmTargetTiming[]; taps: number[];
  startStamp: number; countDuration: number; frame?: number; stopClicks?: () => void; stopBacking?: () => void;
};
type Phase = 'ready' | 'loading' | 'count' | 'tap' | 'review';
type View = { phase: Phase; elapsed: number; count: number };

const ready: View = { phase: 'ready', elapsed: 0, count: 0 };
const reviewStatuses = ['onTime', 'early', 'late', 'missed', 'extra'] as const;
const beatGlyph: Partial<Record<number, string>> = { 2: '𝅗𝅥', 4: '♩', 8: '♪', 16: '𝅘𝅥𝅯' };

export function RhythmRun({ document: scoreDocument, selected, voices, selectVoice, visitLabel, delay, onDelay,
  questionVersion, onScored, onAudioBusy }: {
  document: MelodyScore; selected: RhythmOption; voices: RhythmOption[]; selectVoice: (id: string) => void;
  visitLabel: (index: number) => string; delay: number; onDelay: (value: number) => void; questionVersion: number;
  onScored: (attempt: RhythmResultSubmission) => void; onAudioBusy: (busy: boolean) => void;
}) {
  const t = useMessages('practice');
  const formatScore = useSightSingingScoreFormat();
  const { timeline, voice } = selected;
  const active = useRef<Run>(null);
  const pad = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<View>(ready);
  const [take, setTake] = useState<Pick<Run, 'targets' | 'taps' | 'timing'>>();
  const [adjusting, setAdjusting] = useState(false);
  const review = useMemo(() => take && scoreRhythm(take.targets, take.taps, take.timing, delay), [take, delay]);
  const [reviewVisit, setReviewVisit] = useState(0);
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
  useEffect(() => { stopReplay(true); }, [delay, stopReplay]);
  const busy = view.phase === 'count' || view.phase === 'tap' || view.phase === 'loading';
  useEffect(() => { onAudioBusy(busy); return () => onAudioBusy(false); }, [busy, onAudioBusy]);

  const stop = useCallback(() => {
    const run = active.current;
    active.current = null;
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
    if (acceptsRhythmTap(time, run.timing)) run.taps.push(time);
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
      run = { context, timing, targets,
        taps: [], startStamp: NaN, countDuration: timeline.countBeats * period };
      active.current = run;
      const current = run;
      setTake(undefined);
      setAdjusting(false);
      setAttempt(previous => previous + 1);
      setView({ ...ready, phase: 'loading' });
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
          setTake({ targets: current.targets, taps: current.taps, timing });
          if (ranked) {
            const score = scoreRhythm(current.targets, current.taps, timing, startDelay).points;
            if (score > 0) onScored({ id: crypto.randomUUID(), version: questionVersion, score,
              voiceId: voice.id, voiceName: selected.label.trim().slice(0, 240), speed: 1, delay: startDelay, metronome: true, backing: false });
          }
          setReviewVisit(timeline.measures[0].visit);
          setView({ ...ready, phase: 'review' });
          return;
        }
        const elapsed = Math.max(0, Math.min(timeline.duration, time * nextSpeed));
        const count = Math.max(0, Math.floor((time + current.countDuration) / period) + 1);
        setView(previous => time >= 0 ? { phase: 'tap', elapsed, count: 0 } :
          previous.phase === 'count' && previous.count === count ? previous : { phase: 'count', elapsed: 0, count });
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
      ...timeline.targets[index], status, time: time * timing.speed,
    })), ...review.taps.map(({ time, status }) => {
      const at = Math.min(timeline.duration, Math.max(0, time * timing.speed));
      const measure = timeline.measures.find(item => at < item.end) ?? timeline.measures.at(-1)!;
      return { time: at, visit: measure.visit, status };
    })];
  }, [review, take, timeline]);

  const { phase, elapsed, count } = view;
  const displayedSpeed = take?.timing.speed ?? speed;
  const position = phase === 'review' && replayTime !== null ? Math.max(0, replayTime * displayedSpeed) : elapsed;
  const measure = (phase === 'review' && replayTime === null ? timeline.measures.find(item => item.visit === reviewVisit)
    : timeline.measures.find(item => position < item.end)) ?? timeline.measures.at(-1)!;
  const retry = () => {
    stopReplay(true);
    setTake(undefined);
    setAdjusting(false);
    setFailure(false);
    setView(ready);
  };
  const repeats = new Set(timeline.measures.map(item => item.bar)).size < timeline.measures.length;
  const cancel = () => { stop(); setView(ready); };
  const pointerTap = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault(); // Keep the current keyboard focus where the user placed it.
    capture(event.timeStamp);
  };
  return <section className="challenge-run rhythm-run" data-phase={phase}>
    <ChallengeNotation score={scoreDocument.score} voice={voice} melody={timeline} measure={measure}
      elapsed={position} positioned={phase === 'tap' || phase === 'review' && replayTime !== null} followRun={attempt} attemptReset={attempt}
      bpm={Math.round(timeline.bpm * displayedSpeed * (beatGlyph[timeline.denominator] ? timeline.denominator / 4 : 1))}
      tempoBeat={beatGlyph[timeline.denominator]} rhythm rhythmMarks={marks} />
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
        <button ref={pad} type="button" className="primary-button rhythm-pad" onPointerDown={pointerTap}
          onClick={event => { if (event.detail === 0) capture(event.timeStamp); }}>
          <Drum size={22} aria-hidden="true" />{t('rhythm.tap')} <kbd>{t('rhythm.space')}</kbd>
        </button>
      </> : <>
        {review && take ? <>
          <div className="rhythm-result-heading">
            <strong>{t('sight.takeScore', { score: formatScore(review.points) })}</strong>
            <span>{t('rhythm.result', { hits: review.counts.onTime, total: timeline.targets.length })}</span>
          </div>
          <RhythmReviewTrack score={review} timeline={timeline} speed={take.timing.speed} playbackTime={replayTime} />
          <details className="rhythm-summary">
            <summary>{t('sight.review')}</summary>
            <ul className="rhythm-counts" role="list">
              {reviewStatuses.slice(1).map(status => <li key={status} data-status={status}>
                {t(`rhythm.${status}`)} <b>{review.counts[status]}</b>
              </li>)}
            </ul>
            {repeats && <select aria-label={t('rhythm.reviewVisit')} value={reviewVisit} onChange={event => {
              stopReplay(true);
              setReviewVisit(Number(event.target.value));
            }}>
              {timeline.measures.map(item => <option key={item.visit} value={item.visit}>{visitLabel(item.visit)}</option>)}
            </select>}
          </details>
          {adjusting && <RhythmLatencyControls value={delay} onChange={onDelay} onDone={() => setAdjusting(false)} />}
          <div className="rhythm-actions">
            <button type="button" className="primary-button challenge-review-play" onClick={() => {
              setFailure(false);
              void toggleReplay(review, timeline.duration / take.timing.speed);
            }}>
              {playing ? <Square size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}
              {t(playing ? 'sight.stopReplay' : 'sight.latency.listen')}
            </button>
            {!adjusting && <button type="button" className="secondary-button" onClick={() => {
              stopReplay(true);
              setAdjusting(true);
            }}>{t('rhythm.adjustDelay')}</button>}
            <button type="button" className="secondary-button" onClick={retry}>
              <RotateCcw size={17} aria-hidden="true" />{t('sight.retry')}
            </button>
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
