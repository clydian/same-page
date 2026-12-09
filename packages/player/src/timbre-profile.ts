import type * as alphaTab from "@coderline/alphatab";
import type { MusicXmlPartTimbre } from "./musicxml-direction-timing.ts";

export type ToneMode = "choir" | "warm-piano";
export type TimbreRole = "vocal" | "accompaniment" | "other";

export interface ToneProfile {
  label: string;
  program: number;
  bank: number;
  description: string;
}

export const ACOUSTIC_PIANO = { bank: 0, program: 0 } as const;

export const TONE_PROFILES: Record<ToneMode, ToneProfile> = {
  choir: {
    label: "合唱人声",
    program: 52,
    bank: 0,
    description: "合唱声部使用采样的“啊”人声，仅作音高参考，不会演唱歌词；伴奏保持不变。",
  },
  "warm-piano": {
    label: "柔和电钢琴",
    program: 4,
    bank: 0,
    description: "合唱声部使用较柔和的电钢琴；钢琴、竖琴等伴奏保留乐谱原音色。",
  },
};

const ACCOMPANIMENT_PATTERN =
  /accompaniment|keyboard|piano|pianoforte|organ|harp|celesta|guitar|strings?|orchestra/i;
const NON_VOCAL_INSTRUMENT_PATTERN =
  /sax|flute|clarinet|oboe|bassoon|horn|trumpet|trombone|tuba|violin|viola|cello|contrabass|double bass|electric bass|acoustic bass|synth bass|recorder|percussion|drums?/i;
const EXPLICIT_VOCAL_PATTERN =
  /soprano|mezzo|contralto|countertenor|choir|chorus|voice|vocal|singer/i;
const AMBIGUOUS_VOCAL_PATTERN = /(?:^|\W)(?:alto|tenor|baritone|bass|treble)(?:\W|$)/i;
const VOCAL_PROGRAMS = new Set([52, 53, 54]);
const INSTRUMENT_AUTOMATION = 2;

export const classifyTimbreRoles = (
  tracks: alphaTab.model.Track[],
  expectedParts: string[],
): TimbreRole[] => {
  const scoreIdentity = `${expectedParts.join(" ")} ${tracks.map(({ name }) => name ?? "").join(" ")}`;
  const hasChoralContext = EXPLICIT_VOCAL_PATTERN.test(scoreIdentity);
  return tracks.map((track, index) => {
    const identity = `${track.name ?? ""} ${expectedParts[index] ?? ""}`;
    if (ACCOMPANIMENT_PATTERN.test(identity)) return "accompaniment";
    if (NON_VOCAL_INSTRUMENT_PATTERN.test(identity)) return "other";
    if (
      VOCAL_PROGRAMS.has(track.playbackInfo.program) ||
      EXPLICIT_VOCAL_PATTERN.test(identity) ||
      (hasChoralContext && AMBIGUOUS_VOCAL_PATTERN.test(identity))
    ) {
      return "vocal";
    }
    return "other";
  });
};

const rewriteInstrumentAutomations = (
  track: alphaTab.model.Track,
  program: number,
): void => {
  for (const staff of track.staves) {
    for (const bar of staff.bars) {
      for (const voice of bar.voices) {
        for (const beat of voice.beats) {
          for (const automation of beat.automations) {
            if (automation.type === INSTRUMENT_AUTOMATION) {
              automation.value = program;
            }
          }
        }
      }
    }
  }
};

export const applyTimbreProfile = (
  tracks: alphaTab.model.Track[],
  mode: ToneMode,
  roles: TimbreRole[],
): void => {
  const profile = TONE_PROFILES[mode];
  applyTimbreMix(tracks, roles);
  tracks.forEach((track, index) => {
    if (roles[index] !== "vocal") return;
    track.playbackInfo.bank = profile.bank;
    track.playbackInfo.program = profile.program;
    rewriteInstrumentAutomations(track, profile.program);
  });
};

function applyTimbreMix(tracks: alphaTab.model.Track[], roles: TimbreRole[]): void {
  const vocalBalances = [6, 7, 9, 10];
  let vocalIndex = 0;

  tracks.forEach((track, index) => {
    const role = roles[index];
    if (role === "vocal") {
      track.playbackInfo.volume = 16;
      track.playbackInfo.balance = vocalBalances[vocalIndex++ % vocalBalances.length];
    } else if (role === "accompaniment") {
      track.playbackInfo.volume = 13;
      track.playbackInfo.balance = 8;
    }
  });
}

const namedInstruments = [
  [/\belectric[ .-]+piano\b|电钢琴|電鋼琴/i, 4],
  [/\bpiano(?:forte)?\b|钢琴|鋼琴/i, ACOUSTIC_PIANO.program],
  [/\bharpsichord\b|羽管键琴|大鍵琴/i, 6],
  [/\bcelesta\b|钢片琴|鋼片琴/i, 8],
  [/\borgan\b|管风琴|管風琴/i, 19],
  [/\bdouble[ .-]+bass\b|\bcontrabass\b|低音提琴/i, 43],
  [/\bacoustic[ .-]+bass\b/i, 32],
  [/\belectric[ .-]+bass\b|电贝斯|電貝斯/i, 33],
  [/\belectric[ .-]+guitar\b|电吉他|電吉他/i, 27],
  [/\bguitar\b|吉他/i, 24],
  [/\bviolin\b|小提琴/i, 40],
  [/\bviola\b|中提琴/i, 41],
  [/\bcello\b|大提琴/i, 42],
  [/\bharp\b|竖琴|豎琴/i, 46],
  [/\bstrings?\b|弦乐|弦樂/i, 48],
  [/\bchoir[ .-]+aahs\b/i, TONE_PROFILES.choir.program],
  [/\bvoice[ .-]+oohs\b/i, 53],
  [/\bsoprano[ .-]+sax(?:ophone)?\b/i, 64],
  [/\btenor[ .-]+sax(?:ophone)?\b/i, 66],
  [/\bbaritone[ .-]+sax(?:ophone)?\b/i, 67],
  [/\bsax(?:ophone)?\b|萨克斯|薩克斯/i, 65],
  [/\btrumpet\b|小号|小號/i, 56],
  [/\btrombone\b|长号|長號/i, 57],
  [/\btuba\b|大号|大號/i, 58],
  [/\bfrench[ .-]+horn\b|圆号|圓號/i, 60],
  [/\boboe\b|双簧管|雙簧管/i, 68],
  [/\bbassoon\b|巴松|大管/i, 70],
  [/\bclarinet\b|单簧管|單簧管/i, 71],
  [/\bpiccolo\b|短笛/i, 72],
  [/\bflute\b|长笛|長笛/i, 73],
  [/\brecorder\b|竖笛|直笛/i, 74],
] as const;

function programForName(name: string): number | undefined {
  return namedInstruments.find(([pattern]) => pattern.test(name))?.[1];
}

/** Use source declarations so the synth's fallback program cannot exclude an unknown part. */
export function isMusicXmlInstrument(track: alphaTab.model.Track, part?: MusicXmlPartTimbre): boolean {
  if (track.isPercussion) return true;
  const names = [...(part?.names ?? []), track.name];
  const namedProgram = names.map(programForName).find(value => value !== undefined);
  if (namedProgram !== undefined) return !VOCAL_PROGRAMS.has(namedProgram);
  return part?.program !== undefined && !VOCAL_PROGRAMS.has(part.program)
    && !names.some(name => EXPLICIT_VOCAL_PATTERN.test(name) || AMBIGUOUS_VOCAL_PATTERN.test(name));
}

export function applyMusicXmlTimbres(tracks: alphaTab.model.Track[], source: MusicXmlPartTimbre[]): void {
  applyTimbreMix(tracks, classifyTimbreRoles(tracks, []));
  for (const track of tracks) {
    if (track.isPercussion) continue;
    const part = source[track.index];
    const program = part?.program ?? [...(part?.names ?? []), track.name]
      .map(programForName).find(value => value !== undefined) ?? TONE_PROFILES.choir.program;
    const opening = track.staves[0]?.bars[0]?.voices[0]?.beats[0]?.getAutomation(INSTRUMENT_AUTOMATION);
    // AlphaTab also inserts a program event on the first beat when the XML has no opening change.
    if (opening && !part?.openingProgramChange && opening.value === track.playbackInfo.program) opening.value = program;
    track.playbackInfo.program = program;
    track.playbackInfo.bank = part?.bank ?? 0;
  }
}
