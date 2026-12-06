import { clickSamples, schedulePracticeClick } from '../playback/click-audio';
import type { RhythmAudioRun } from '../rhythm-practice/audio-run';
import type { Pulse } from './pattern';

const lead = .045;
const horizon = .12;
type Settings = { bpm: number; pulses: readonly Pulse[] };

export function playMetronome(run: RhythmAudioRun, initial: Settings, show: (pulse: Pulse | null) => void) {
  const { context } = run;
  const buffers = [
    clickSamples(context.sampleRate, .85, .047),
    clickSamples(context.sampleRate),
    clickSamples(context.sampleRate, 1.23, .18),
  ].map(samples => {
    const buffer = context.createBuffer(1, samples.length, context.sampleRate);
    buffer.getChannelData(0).set(samples);
    return buffer;
  });

  function connect() {
    const output = context.createGain();
    output.connect(context.destination);
    return output;
  }

  let output = connect();
  let settings = initial;
  let next = 0;
  let when = context.currentTime + lead;
  let last: { when: number; pulse: Pulse } | undefined;
  const upcoming: { when: number; pulse: Pulse }[] = [];
  const schedule = () => {
    const now = context.currentTime;
    // A stalled foreground tab resumes in time instead of firing a backlog.
    if (when < now) when = now + lead;
    while (when < now + horizon) {
      const pulse = settings.pulses[next];
      schedulePracticeClick(context, buffers[pulse.accent], when, output);
      last = { when, pulse };
      upcoming.push(last);
      when += pulse.length * 60 / settings.bpm;
      next = (next + 1) % settings.pulses.length;
    }
  };

  const timer = window.setInterval(schedule, 25);
  run.own(() => {
    window.clearInterval(timer);
    output.disconnect();
  });
  schedule();
  run.animate(now => {
    const { performanceTime, contextTime } = context.getOutputTimestamp?.() ?? {};
    // Some WebKit configurations report output timestamps in the future.
    // Keep the display on the scheduling clock when that estimate is unusable.
    const current = context.currentTime;
    const heardThrough = performanceTime && contextTime !== undefined && performanceTime <= performance.now()
      ? Math.min(current, contextTime + (now - performanceTime) / 1000)
      : current;
    let audible: Pulse | undefined;
    while (upcoming[0] && upcoming[0].when <= heardThrough) audible = upcoming.shift()?.pulse;
    if (audible) show(audible);
  });

  return (nextSettings: Settings) => {
    if (nextSettings.pulses !== settings.pulses) {
      output.disconnect();
      output = connect();
      upcoming.length = 0;
      last = undefined;
      next = 0;
      when = context.currentTime + lead;
      show(null);
    } else if (last && nextSettings.bpm !== settings.bpm) {
      when = Math.max(context.currentTime + lead, last.when + last.pulse.length * 60 / nextSettings.bpm);
    }
    settings = nextSettings;
    schedule();
  };
}
