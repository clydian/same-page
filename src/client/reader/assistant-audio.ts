import { ACOUSTIC_PIANO } from "@same-page/player/timbre-profile";
import { voiceTimeline, type Bars } from "../../shared/score-assistant";
import { createPracticePartAudio } from "../sight-singing/choir-backing";

// Use the practice player's tested synthesis rate. The piano filter can
// produce non-finite samples at 24 kHz, even when the timeline is correct.
export function renderExcerpt(bars: Bars, key: string, bpm: number, font: Uint8Array) {
  const { notes, duration } = voiceTimeline(bars, key, bpm);
  if (!notes.length || duration > 120) throw Error("excerpt");
  const rate = 48000;
  const backing = createPracticePartAudio([notes], duration, font, rate, ACOUSTIC_PIANO);
  return { backing, rate, duration };
}
