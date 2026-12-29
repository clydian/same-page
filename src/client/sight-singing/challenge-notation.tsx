import { createPortal } from 'react-dom';
import { AlphaTabApi, LayoutMode, model, NotationElement, PlayerMode, StaveProfile, type rendering } from '@coderline/alphatab';
import { isPointerDrag, ScoreFollowSession, type PointerPosition } from '@same-page/player/score-follow';
import { createSolfegeOverlay } from '@same-page/player/solfege-degree';
import { memo, useEffect, useEffectEvent, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { useMessages } from '../../i18n';
import { notationFontDirectory } from '../../shared/asset-url';
import { NotationZoom } from '../playback/notation-zoom';
import type { Melody, MelodyMeasure, MelodyScore, MelodyVoice } from './melody';
import type { NotationNoteHit } from './note-preview';
import { shadeContext } from './notation-crop';
import { notationScore, samePart, type PartFocus } from './notation-score';
import { matchesNotationResult, notationFeedbackAtVisit, notationVisits, type NotationFeedback, type NotationResult } from './notation-feedback';
import { beamPairs, tintBeams } from './notation-beams';
import { measureAnchors, positionAt } from './notation-timing';
import { formatCents, pitchName, type PitchFrame } from './pitch-feedback';
import type { RhythmReview } from '../rhythm-practice/review-points';
import { ScorePitchTrace } from './score-pitch-trace';
import './challenge-notation.css';

type Bounds = { x: number; y: number; w: number; h: number };
type ScrollDirection = 'vertical' | 'horizontal';
type NoteTarget = NotationNoteHit & { key: string; beatClass: string; head: rendering.NoteBounds; bounds: Bounds; system: Bounds; staffTop: number; label: string; singleStem: boolean; rhythmAttack: boolean };
type Geometry = {
  score: MelodyScore['score']; direction: ScrollDirection; scale: number; lookup: rendering.BoundsLookup; notes: NoteTarget[];
};

const defaultScale = .9;
const centerX = (bounds: Bounds) => bounds.x + bounds.w / 2;
const centerY = (bounds: Bounds) => bounds.y + bounds.h / 2;

function buildGeometry(api: AlphaTabApi, score: Geometry['score'], direction: ScrollDirection, scale: number, rhythm?: boolean): Geometry | null {
  const lookup = api.boundsLookup;
  if (!lookup) return null;
  const notes: NoteTarget[] = [];
  // Horizontal rendering reports the same system for each lazy SVG partial.
  const systems = direction === 'horizontal' ? lookup.staffSystems.slice(0, 1) : lookup.staffSystems;
  for (const system of systems) for (const master of system.bars) for (const bar of master.bars) {
    for (const { beat, notes: heads } of bar.beats) {
      // Worker-deserialized BarBounds does not carry a bar model reference.
      const { staff } = beat.voice.bar;
      const part = { track: staff.track.index, staff: staff.index, voice: beat.voice.index };
      const singleStem = heads?.length === 1 && beat.voice.bar.voices.every(candidate =>
        candidate === beat.voice || candidate.beats.every(other => other.isRest));
      for (const head of heads ?? []) {
        const { note, noteHeadBounds: bounds } = head;
        if (note.isCue || (!rhythm && (note.isPercussion || note.isDead)) || !note.isVisible || bounds.w <= 0 || bounds.h <= 0) continue;
        notes.push({ ...part, key: `${system.index}:${note.id}`, beatClass: `b${beat.id}`, midi: note.realValue, head, bounds,
          bar: master.index, beatIndex: beat.index, label: staff.track.name, singleStem, system: system.realBounds, staffTop: bar.realBounds.y,
          rhythmAttack: !note.tieOrigin || note.tieOrigin.isCue });
      }
    }
  }
  return { score, direction, scale, lookup, notes };
}

const NotationButtons = memo(function NotationButtons({ notes, voice, results, onNote, sounding }: {
  sounding?: NotationNoteHit;
  notes: readonly NoteTarget[]; voice: PartFocus; results: ReadonlyMap<string, NotationFeedback>;
  onNote(hit: NoteTarget): void;
}) {
  const t = useMessages('practice');
  const [focusKey, setFocusKey] = useState('');
  const buttons = useRef<HTMLDivElement>(null);
  const focused = notes.find(note => note.key === focusKey) ?? notes.find(note => samePart(note, voice)) ?? notes[0];
  const activate = (event: MouseEvent<HTMLButtonElement>, target: NoteTarget) => {
    if (!event.detail || !buttons.current) { onNote(target); return; }
    const rect = buttons.current.getBoundingClientRect();
    const x = (event.clientX - rect.left) * buttons.current.offsetWidth / rect.width;
    const y = (event.clientY - rect.top) * buttons.current.offsetHeight / rect.height;
    // Nearby chord noteheads can share a touch target. Resolve the pointer to
    // the closest actual head while a keyboard activation keeps its own note.
    let selected = target, distance = Math.hypot(x - centerX(target.bounds), y - centerY(target.bounds));
    for (const note of notes) {
      const deltaX = Math.abs(x - centerX(note.bounds)), deltaY = Math.abs(y - centerY(note.bounds));
      if (deltaX > 13 || deltaY > 13) continue;
      const next = Math.hypot(deltaX, deltaY);
      if (next < distance) { selected = note; distance = next; }
    }
    onNote(selected);
  };
  return <div ref={buttons} className="challenge-note-layer">
    {notes.map((note, index) => {
      const result = results.get(note.key);
      const description = result?.unrecorded ? t('reviewPlayback.unrecorded') : result ? [
        t(`sight.${result.status}`),
        ...(result.cents === null ? [] : [`${t('sight.pitchError')} ${formatCents(result.cents)}`]),
      ].join(' · ') : undefined;
      return <button key={note.key} type="button" className="challenge-notation-note"
      style={{ left: centerX(note.bounds), top: centerY(note.bounds) }}
      data-sounding={sounding && samePart(note, sounding) && note.bar === sounding.bar &&
        note.beatIndex === sounding.beatIndex && note.midi === sounding.midi || undefined}
      data-midi={note.midi} data-bar={note.bar} data-track={note.track} data-staff={note.staff} data-voice={note.voice}
      data-beat-index={note.beatIndex} data-focused-part={samePart(note, voice)} tabIndex={focused === note ? 0 : -1}
      aria-label={t('sight.notationNote', { part: note.label || t('sight.voice'), pitch: pitchName(note.midi), measure: note.bar + 1 })}
      aria-description={description}
      aria-keyshortcuts="ArrowLeft ArrowRight Home End" onFocus={() => setFocusKey(note.key)} onClick={event => activate(event, note)}
      onKeyDown={event => {
        const next = event.key === 'ArrowRight' ? index + 1 : event.key === 'ArrowLeft' ? index - 1
          : event.key === 'Home' ? 0 : event.key === 'End' ? notes.length - 1 : null;
        if (next === null) return;
        event.preventDefault();
        const target = buttons.current?.children.item(next);
        if (target instanceof HTMLButtonElement) target.focus();
      }} />;
    })}
  </div>;
});

const labelHeight = 16;
const overlaps = (a: Bounds, b: Bounds) =>
  a.x < b.x + b.w + 1 && a.x + a.w + 1 > b.x && a.y < b.y + b.h + 1 && a.y + a.h + 1 > b.y;

function engravingObstacles(element: HTMLDivElement) {
  const sheet = element.getBoundingClientRect();
  const scale = element.offsetWidth ? sheet.width / element.offsetWidth : 0;
  if (!scale) return [];
  const canvas = document.createElement('canvas').getContext('2d');
  return [...element.querySelectorAll('svg :is(text, path, rect, polygon, line, polyline, ellipse, circle, use)')].flatMap(glyph => {
    let { left, top, width, height } = glyph.getBoundingClientRect();
    // AlphaTab's music-font text boxes span the full font metrics (130 px
    // at normal zoom), not the drawn clef, notehead, or accidental.
    if (canvas && glyph instanceof SVGTextElement && glyph.matches('g.at > text') && glyph.getNumberOfChars()) {
      const matrix = glyph.getScreenCTM();
      if (matrix) {
        const style = getComputedStyle(glyph);
        canvas.font = `${style.fontSize} ${style.fontFamily}`;
        const ink = canvas.measureText(glyph.textContent ?? '');
        const start = glyph.getStartPositionOfChar(0).matrixTransform(matrix);
        left = start.x - ink.actualBoundingBoxLeft * matrix.a;
        top = start.y - ink.actualBoundingBoxAscent * matrix.d;
        width = (ink.actualBoundingBoxLeft + ink.actualBoundingBoxRight) * matrix.a;
        height = (ink.actualBoundingBoxAscent + ink.actualBoundingBoxDescent) * matrix.d;
      }
    }
    // Do not reserve the entire length of thin staff rules.
    if (!width || !height || glyph.tagName !== 'text' && width / scale >= 24 && height / scale <= 1.5) return [];
    return [{ x: (left - sheet.left) / scale, y: (top - sheet.top) / scale, w: width / scale, h: height / scale }];
  });
}

function placePitchLabels(notes: NoteTarget[], results: ReadonlyMap<string, NotationResult>, engraving: Bounds[]) {
  const ordered = notes.flatMap(note => {
    const result = results.get(note.key);
    return result && !result.unrecorded && !result.continuation && result.cents !== null ? [{ note, cents: result.cents, status: result.status }] : [];
  }).sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents));
  engraving.sort((a, b) => b.y - a.y);
  const occupied = [...engraving, ...notes.map(note => note.bounds)];
  return ordered.flatMap(({ note, cents, status }) => {
    const text = formatCents(cents), w = text.length * 8 + 4;
    const { bounds, system } = note;
    const above = centerY(bounds) - labelHeight - 3;
    // A beam or stem can sit right above the notehead. Prefer moving just
    // beyond the engraving to piling numbers in the middle of the staff.
    // 1.9 can group the staff and attribution into a single obstacle.
    // Allow one more row above it while keeping the label on the sheet.
    const position = [0, 14].map(offset => {
      const candidate = { x: centerX(bounds) - w / 2 + offset, y: above, w, h: labelHeight };
      for (const obstacle of engraving) {
        if (overlaps(candidate, obstacle)) candidate.y = obstacle.y - labelHeight - 2;
      }
      return candidate;
    }).find(candidate =>
      candidate.x >= system.x && candidate.x + w <= system.x + system.w &&
      candidate.y >= Math.max(0, above - 3 * labelHeight) && candidate.y + labelHeight <= system.y + system.h &&
      !occupied.some(bounds => overlaps(candidate, bounds)));
    if (!position) return [];
    occupied.push(position);
    return [{ key: note.key, status, text, position }];
  });
}

type AssessedHead = Pick<NoteTarget, 'bounds' | 'singleStem'> & { status: NotationFeedback['status'] | 'early' | 'late' };
type Stem = { element: SVGRectElement; bounds: DOMRect };

function findStem(bounds: Bounds, stems: Stem[], sheet: DOMRect, scale: number) {
  const y = centerY(bounds);
  const matches = stems.filter(({ bounds: stem }) => {
    const x = (stem.left + stem.width / 2 - sheet.left) / scale;
    const top = (stem.top - sheet.top) / scale, bottom = (stem.bottom - sheet.top) / scale;
    return Math.min(Math.abs(x - bounds.x), Math.abs(x - (bounds.x + bounds.w))) < 1.6 &&
      Math.min(Math.abs(top - y), Math.abs(bottom - y)) < 2;
  });
  return matches.length === 1 ? matches[0].element : undefined;
}

function isNotehead(text: SVGTextElement) {
  if (text.textContent?.length !== 1) return false;
  const symbol = text.textContent.charCodeAt(0);
  return model.MusicFontSymbol[symbol]?.startsWith('Notehead') && symbol !== model.MusicFontSymbol.NoteheadParenthesis;
}

function tintNoteheads(group: SVGGElement, heads: AssessedHead[], sheet: DOMRect, scale: number, stems: Stem[], marked: Set<SVGElement>) {
  // SVG music symbols carry the same translated origin as AlphaTab's notehead
  // lookup. Match inside the beat so chord tones do not color their neighbors.
  for (const glyph of group.querySelectorAll<SVGGElement>('g.at')) {
    const text = glyph.querySelector<SVGTextElement>('text');
    if (!text || !isNotehead(text)) continue;
    const origin = glyph.getScreenCTM();
    if (!origin) continue;
    const x = (origin.e - sheet.left) / scale, y = (origin.f - sheet.top) / scale;
    const head = heads.find(({ bounds }) => Math.abs(centerY(bounds) - y) < 1.5 &&
      Math.min(Math.abs(bounds.x - x), Math.abs(centerX(bounds) - x)) < 1.5);
    if (!head) continue;
    text.dataset.challengeFeedback = head.status;
    marked.add(text);
    if (!head.singleStem) continue;
    const stem = findStem(head.bounds, stems, sheet, scale);
    if (stem) {
      stem.dataset.challengeFeedback = head.status;
      marked.add(stem);
    }
  }
}

export function ChallengeNotation({ solo, reviewTools, reviewCursor, score, voice, partView, melody, measure, elapsed, positioned, followRun, attemptReset, onReady, sounding, onNote, onMeasure, feedback, showSolfege, pitchFrames, traceMode, traceThrough, bpm, tempoBeat = '♩', rhythm, rhythmMarks, rhythmSelection, rhythmInspection }: {
  score: MelodyScore['score']; voice: MelodyVoice; melody: Pick<Melody, 'measures' | 'staffBeats'>; measure: MelodyMeasure; elapsed: number; positioned: boolean; followRun: number;
  reviewTools?: HTMLDivElement | null;
  reviewCursor?: boolean;
  solo?: boolean;
  partView?: 'part' | 'unmatched';
  attemptReset: number;
  onReady?: () => void; sounding?: NotationNoteHit;
  onNote?: (note: NotationNoteHit) => void; onMeasure?: (bar: number) => void; feedback?: readonly NotationFeedback[];
  showSolfege?: boolean;
  pitchFrames?: PitchFrame[]; traceMode?: 'recording' | 'replaying';
  traceThrough?: number; bpm: number; tempoBeat?: string; rhythm?: boolean; rhythmMarks?: RhythmReview['targets']; rhythmSelection?: string; rhythmInspection?: string;
}) {
  const t = useMessages('practice');
  const beamId = useId();
  const viewport = useRef<HTMLDivElement>(null), notation = useRef<HTMLDivElement>(null);
  const hadPosition = useRef(false);
  const browseAnchor = useRef<number | null>(null);
  const pointer = useRef<PointerPosition | null>(null);
  const autoScroll = useRef<PointerPosition | null>(null);
  const [scrollIntent] = useState(() => new ScoreFollowSession());
  const [paused, setPaused] = useState<string>();
  const [scope, setScope] = useState<'part' | 'full'>('full');
  const [direction, setDirection] = useState<ScrollDirection>('vertical');
  const [scale, setScale] = useState(defaultScale);
  const horizontal = direction === 'horizontal';
  const followKey = `${attemptReset}:${followRun}:${rhythmInspection ?? ''}`;
  const manual = paused === followKey;
  const [geometry, setGeometry] = useState<Geometry | null>(null);
  const played = useMemo(() => new Set(melody.measures.map(bar => bar.bar)), [melody.measures]);
  const min = Math.min(...played), max = Math.max(...played);
  const cropped = useMemo(() => melody.measures.some(bar => bar.clip), [melody.measures]);
  const display = useMemo(() => {
    const layout = notationScore(score, voice, scope === 'full', min, max, partView);
    if (cropped) shadeContext(layout.score, layout.focus, melody.measures, min, max);
    return layout;
  }, [score, voice, partView, scope, min, max, cropped, melody.measures]);
  const rendered = geometry?.score === display.score && geometry.direction === direction && geometry.scale === scale ? geometry : null;
  const ready = useEffectEvent(() => onReady?.());
  useEffect(() => { if (rendered) ready(); }, [rendered, voice]);
  const notes = useMemo(() => rendered?.notes.filter(note => played.has(note.bar)) ?? [], [played, rendered]);
  useLayoutEffect(() => {
    const element = notation.current;
    if (!showSolfege || !element || !notes.length) return;
    const overlay = createSolfegeOverlay(element.ownerDocument, notes.map(note => note.head), scale);
    element.append(overlay);
    return () => overlay.remove();
  }, [showSolfege, notes, scale]);
  const currentVisit = measure.visit;
  const rhythmVisits = useMemo(() => rhythmMarks && notationVisits(melody.measures, currentVisit), [melody.measures, rhythmMarks, currentVisit]);
  const [labels, setLabels] = useState<ReturnType<typeof placePitchLabels>>([]);
  const [selection, select] = useState<{ note: NoteTarget; attempt: number; voice: string; visit: number }>();
  const { results, tinted, timing } = useMemo(() => {
    const timing: { key: string; text: string; position: Bounds }[] = [];
    const results = new Map<string, NotationResult>(), tinted = new Map<string, AssessedHead[]>();
    const visited = notationFeedbackAtVisit(melody, feedback, currentVisit);
    const rhythmAtBeat = new Map(rhythmMarks?.map(mark => [`${mark.visit}:${mark.beatIndex}`, mark]));
    for (const note of notes) {
      if (!samePart(note, display.part)) continue;
      if (rhythmVisits) {
        const mark = rhythmAtBeat.get(`${rhythmVisits.get(note.bar)}:${note.beatIndex}`);
        if (!mark || !note.rhythmAttack) continue;
        if (mark.status === 'early' || mark.status === 'late') {
          const text = t(`rhythm.mark.${mark.status}`);
          const w = text.length * 8 + 8;
          const x = Math.max(0, centerX(note.bounds) - w / 2);
          timing.push({ key: mark.key, text, position: { x, y: Math.max(0, note.staffTop - 22), w, h: labelHeight } });
        }
        const heads = tinted.get(note.beatClass) ?? [];
        heads.push({ bounds: note.bounds, status: mark.status === 'onTime' ? 'inTune' : mark.status, singleStem: note.singleStem });
        tinted.set(note.beatClass, heads);
        continue;
      }
      const result = visited.get(`${note.bar}:${note.beatIndex}`);
      if (!matchesNotationResult(result, note.midi)) continue;
      results.set(note.key, result);
      if (result.status === 'insufficientData') continue;
      const heads = tinted.get(note.beatClass) ?? [];
      if (result.unrecorded) continue;
      heads.push({ bounds: note.bounds, status: result.status, singleStem: note.singleStem });
      tinted.set(note.beatClass, heads);
    }
    return { results, tinted, timing };
  }, [melody, feedback, currentVisit, notes, display.part, rhythmMarks, rhythmVisits, t]);

  // Reserve the selected beat first, even if its neighbour is in another bar.
  const timingLabels = useMemo(() => {
    const active = timing.find(label => label.key === rhythmSelection);
    const visible: typeof timing = [];
    for (const label of timing) {
      const last = visible.at(-1);
      if (active && label !== active && overlaps(label.position, active.position)) continue;
      if (!last || !overlaps(label.position, last.position)) visible.push(label);
    }
    return visible;
  }, [timing, rhythmSelection]);

  const selected = feedback && selection?.attempt === attemptReset && selection.voice === voice.id ? selection : undefined;
  const detail = useMemo(() => {
    if (!selected || selected.note.bar !== measure.bar || notationVisits(melody.measures, selected.visit).get(measure.bar) !== currentVisit) return;
    const { note, visit } = selected;
    const result = notationFeedbackAtVisit(melody, feedback, visit).get(`${note.bar}:${note.beatIndex}`);
    if (!matchesNotationResult(result, note.midi)) return;
    return result;
  }, [melody, feedback, selected, measure.bar, currentVisit]);

  useLayoutEffect(() => {
    const element = notation.current;
    if (!rendered || !element || !results.size) {
      setLabels(previous => previous.length ? [] : previous);
      return;
    }
    const layout = () => setLabels(placePitchLabels(rendered.notes, results, engravingObstacles(element)));
    // AlphaTab mounts and detaches SVG partials as they enter the viewport.
    const observer = new MutationObserver(layout);
    observer.observe(element, { childList: true, subtree: true });
    layout();
    return () => observer.disconnect();
  }, [rendered, results]);

  const rememberAnchor = () => {
    const host = viewport.current, element = notation.current;
    if (!host || !element || !rendered || (positioned && !manual) || browseAnchor.current !== null ||
      (!host.scrollTop && !host.scrollLeft)) return;
    const frame = host.getBoundingClientRect(), sheet = element.getBoundingClientRect();
    const x = frame.left + host.clientWidth * .32 - sheet.left;
    const y = frame.top + Math.min(32, host.clientHeight * .25) - sheet.top;
    const system = rendered.lookup.staffSystems.find(item => item.realBounds.y + item.realBounds.h > y);
    const bar = system?.findBarAtPos(x) ?? system?.bars[0];
    browseAnchor.current = bar?.index ?? null;
  };
  const rememberResizeAnchor = useEffectEvent(rememberAnchor);

  useEffect(() => {
    const element = notation.current;
    if (!element) return;
    const api = new AlphaTabApi(element, {
      core: { fontDirectory: notationFontDirectory, engine: 'svg', includeNoteBounds: true },
      display: { scale, startBar: min + 1, barCount: max - min + 1, justifyLastSystem: true,
        layoutMode: horizontal ? LayoutMode.Horizontal : LayoutMode.Page, stretchForce: horizontal ? 1.5 : 1,
        staveProfile: StaveProfile.Score,
        resources: { secondaryGlyphColor: '#000000' } },
      player: { playerMode: PlayerMode.Disabled, enableUserInteraction: false },
    });
    api.settings.notation.elements.set(NotationElement.ScoreTitle, false);
    api.settings.notation.elements.set(NotationElement.ScoreSubTitle, false);
    api.settings.notation.elements.set(NotationElement.EffectTempo, false);
    api.updateSettings();
    const update = () => setGeometry(buildGeometry(api, display.score, direction, scale, rhythm));
    // AlphaTab doesn't reflow the horizontal layout on resize.
    const resize = () => { if (!horizontal) rememberResizeAnchor(); };
    api.resize.on(resize);
    api.postRenderFinished.on(update);
    api.renderScore(display.score, display.tracks);
    return () => { api.resize.off(resize); api.postRenderFinished.off(update); api.destroy(); };
  }, [display, min, max, direction, horizontal, scale, rhythm]);

  useLayoutEffect(() => {
    const element = notation.current;
    if (!rendered || !element || !tinted.size) return;
    // AlphaTab caches detached SVGs for offscreen systems. Clear marks on the
    // nodes we painted, including those that are no longer in the viewport.
    const marked = new Set<SVGElement>();
    const clear = () => {
      for (const glyph of marked) glyph.removeAttribute('data-challenge-feedback');
      marked.clear();
    };
    const engravingRatio = rendered.scale / defaultScale;
    const shade = () => {
      clear();
      const sheet = element.getBoundingClientRect();
      const scale = element.offsetWidth ? sheet.width / element.offsetWidth : 1;
      // AlphaTab emits the stems as tall, narrow rectangles alongside the beat
      // groups. Match only a unique endpoint so a shared chord stem stays neutral.
      const stems = new Map<SVGSVGElement, Stem[]>();
      for (const group of element.querySelectorAll<SVGGElement>('g[class^="b"]')) {
        const heads = tinted.get(group.getAttribute('class') ?? '');
        if (!heads || scale <= 0) continue;
        const svg = group.ownerSVGElement;
        if (svg && !stems.has(svg)) {
          stems.set(svg, [...svg.querySelectorAll<SVGRectElement>('rect')]
            .filter(rect => rect.width.baseVal.value > 0 && rect.width.baseVal.value < 1.2 * engravingRatio &&
              rect.height.baseVal.value >= 12 * engravingRatio)
            .map(rect => ({ element: rect, bounds: rect.getBoundingClientRect() })));
        }
        const candidates = svg ? stems.get(svg) ?? [] : [];
        tintNoteheads(group, heads, sheet, scale, candidates, marked);
      }
      for (const [svg, candidates] of stems) tintBeams(svg, candidates.map(stem => stem.element), engravingRatio, marked);
    };
    // Worker system SVGs mount lazily when they enter the viewport.
    const observer = new MutationObserver(shade);
    observer.observe(element, { childList: true, subtree: true });
    shade();
    return () => {
      observer.disconnect();
      clear();
    };
  }, [rendered, tinted]);

  useLayoutEffect(() => {
    scrollIntent.restore();
    browseAnchor.current = null;
    pointer.current = null;
    autoScroll.current = null;
    viewport.current?.scrollTo(0, 0);
  }, [attemptReset, scrollIntent]);

  useLayoutEffect(() => {
    const host = viewport.current, element = notation.current, index = browseAnchor.current;
    if (!host || !element || !rendered || index === null) return;
    browseAnchor.current = null;
    const bar = rendered.lookup.findMasterBarByIndex(index);
    if (!bar) return;
    const bounds = bar.realBounds;
    const frame = host.getBoundingClientRect(), sheet = element.getBoundingClientRect();
    host.scrollTo(horizontal ? host.scrollLeft + sheet.left + bounds.x - frame.left : 0,
      host.scrollTop + sheet.top + bounds.y - frame.top);
  }, [rendered, horizontal]);

  const { row, anchors } = useMemo(() => {
    if (!positioned || !rendered) return {};
    const master = rendered.lookup.findMasterBarByIndex(measure.bar);
    const row = master?.bars.find(item => {
      const staff = item.beats[0]?.beat.voice.bar.staff;
      return staff?.track.index === display.part.track && staff.index === display.part.staff;
    })?.realBounds;
    if (!row) return {};
    return { row, anchors: measureAnchors(rendered.lookup, display.score, display.part, measure, melody.staffBeats) };
  }, [positioned, rendered, measure, display, melody.staffBeats]);
  const position = anchors && positionAt(anchors, elapsed);
  const cursor = position?.x;
  // Avoid prompting an arbitrary line before a divided part is matched.
  const liveBeat = traceMode === 'recording' && partView !== 'unmatched' ? position?.beatId : undefined;
  useLayoutEffect(() => {
    const element = notation.current;
    if (!element || !rendered || liveBeat === undefined) return;
    const marked = new Set<SVGTextElement>();
    const highlight = () => {
      for (const text of element.querySelectorAll<SVGTextElement>(`g.b${liveBeat} g.at text`)) {
        if (!isNotehead(text)) continue;
        text.dataset.singingCurrent = '';
        marked.add(text);
      }
    };
    // A system can mount after the audio clock has entered this beat.
    const observer = new MutationObserver(highlight);
    observer.observe(element, { childList: true, subtree: true });
    highlight();
    return () => {
      observer.disconnect();
      for (const text of marked) delete text.dataset.singingCurrent;
    };
  }, [liveBeat, rendered]);

  const followScore = useEffectEvent(() => {
    const host = viewport.current, element = notation.current;
    if (!host || !element) return;
    if (!positioned && hadPosition.current) host.scrollTo(0, 0);
    hadPosition.current = positioned;
    if (!row || manual || pointer.current || !rhythmInspection && scrollIntent.shouldSuspendForScroll(performance.now(), false)) return;
    const sheet = element.getBoundingClientRect(), frame = host.getBoundingClientRect();
    const scale = element.offsetWidth ? sheet.width / element.offsetWidth : 1;
    if (cursor !== undefined) {
      const left = sheet.left + cursor * scale - frame.left - host.clientWidth * .32;
      host.scrollLeft = Math.max(0, host.scrollLeft + left);
    }
    const system = rendered?.lookup.findMasterBarByIndex(measure.bar)?.staffSystemBounds?.realBounds;
    const vertical = system && system.h * scale + 20 <= host.clientHeight ? system : row;
    const top = sheet.top + vertical.y * scale, bottom = top + vertical.h * scale;
    if (top < frame.top || bottom > frame.bottom) host.scrollTop += top - frame.top - 10;
    autoScroll.current = { x: host.scrollLeft, y: host.scrollTop };
  });
  useLayoutEffect(() => {
    followScore();
  }, [cursor, followKey, manual, measure.bar, positioned, rendered, row, rhythmInspection]);
  useEffect(() => {
    const host = viewport.current;
    if (!host) return;
    const observer = new ResizeObserver(() => followScore());
    observer.observe(host);
    return () => observer.disconnect();
  }, []);

  const noteScrollIntent = () => scrollIntent.noteManualScrollIntent(performance.now());

  const tools = <div className="challenge-notation-tools">
      <span className="challenge-notation-tempo" aria-label={t('adjustedTempo', { beat: tempoBeat, bpm: String(bpm) })}>{tempoBeat} = {bpm}</span>
      <NotationZoom ready={Boolean(rendered)} scale={scale} defaultScale={defaultScale} pinchHint={false} onChange={value => {
        if (value === scale) return;
        rememberAnchor();
        setScale(value);
      }} />
      {!solo && <select aria-label={t('sight.scoreScope')} value={scope} onChange={event => {
        rememberAnchor();
        setScope(event.target.value === 'full' ? 'full' : 'part');
      }}>
        <option value="part">{t('sight.scorePart')}</option>
        <option value="full">{t('sight.scoreFull')}</option>
      </select>}
      <select aria-label={t('sight.scoreScroll')} value={direction} onChange={event => {
        rememberAnchor();
        setDirection(event.target.value === 'horizontal' ? 'horizontal' : 'vertical');
      }}>
        <option value="vertical">{t('sight.scrollVertical')}</option>
        <option value="horizontal">{t('sight.scrollHorizontal')}</option>
      </select>
    </div>;
  const issue = feedback?.find(item => item.visit === currentVisit && !item.unrecorded &&
    (item.status === 'wrongNote' || item.status === 'missed' || item.status === 'sharp' || item.status === 'flat'));
  return <div className="challenge-score-view" data-score-scope={scope} data-scroll-direction={direction}>
    {reviewCursor === undefined ? tools : reviewTools && createPortal(tools, reviewTools)}
    <div ref={viewport} className="challenge-notation" role="group" aria-label={t('sight.notation')} tabIndex={0}
    onWheel={noteScrollIntent}
    onKeyDown={event => {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(event.key)) noteScrollIntent();
    }}
    onPointerDown={event => { pointer.current = { x: event.clientX, y: event.clientY }; }}
    onPointerMove={event => {
      const start = pointer.current;
      if (start && isPointerDrag(start, { x: event.clientX, y: event.clientY })) noteScrollIntent();
    }}
    onPointerCancel={() => { pointer.current = null; noteScrollIntent(); }}
    onPointerUp={() => { pointer.current = null; }} onPointerLeave={() => { pointer.current = null; }}
    onScroll={event => {
      const host = event.currentTarget, automatic = autoScroll.current;
      if (automatic?.x === host.scrollLeft && automatic.y === host.scrollTop) return;
      if (positioned && scrollIntent.shouldSuspendForScroll(performance.now(), false)) {
        scrollIntent.restore();
        setPaused(followKey);
      }
    }}
    onClick={onMeasure ? event => {
      if (!rendered || !(event.target instanceof Element) || event.target.closest('button')) return;
      const element = notation.current;
      if (!element?.offsetWidth) return;
      const sheet = element.getBoundingClientRect(), scale = sheet.width / element.offsetWidth;
      if (!scale) return;
      const x = (event.clientX - sheet.left) / scale, y = (event.clientY - sheet.top) / scale;
      for (const system of rendered.lookup.staffSystems) for (const bar of system.bars) {
        const bounds = bar.realBounds;
        if (played.has(bar.index) && x >= bounds.x && x < bounds.x + bounds.w && y >= bounds.y && y < bounds.y + bounds.h) {
          select(undefined);
          onMeasure(bar.index);
          return;
        }
      }
    } : undefined}>
    <div className="challenge-notation-sheet" style={Object.fromEntries(
      Object.keys(beamPairs).map(key => [`--beam-${key}`, `url("#${beamId}-${key}")`]),
    ) as CSSProperties}>
      <div ref={notation} aria-hidden="true" />
      {tinted.size > 0 && <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
        <defs>
          {Object.entries(beamPairs).map(([key, [first, last]]) => <linearGradient key={key} id={`${beamId}-${key}`}>
            <stop offset="50%" stopColor={`var(--score-${first})`} />
            <stop offset="50%" stopColor={`var(--score-${last})`} />
          </linearGradient>)}
        </defs>
      </svg>}
      {row && (reviewCursor !== undefined || !rhythm && !horizontal && !cropped) && cursor !== undefined && !rhythmInspection &&
        <div className="challenge-current-measure" aria-hidden="true" style={{ left: row.x, top: row.y, width: row.w, height: row.h }} />}
      {row && (reviewCursor !== false || rhythmInspection || cursor === undefined) && <div className={cursor === undefined || rhythmInspection ? 'challenge-current-measure' : 'challenge-score-cursor'} aria-hidden="true"
        data-rhythm-inspection={rhythmInspection ? measure.bar : undefined}
        style={{ left: rhythmInspection ? row.x : cursor ?? row.x, top: row.y, width: cursor === undefined || rhythmInspection ? row.w : 2, height: row.h }} />}
      {rendered && pitchFrames?.length ? <ScorePitchTrace lookup={rendered.lookup} score={display.score} voice={display.part}
        beats={melody.staffBeats} measures={melody.measures} frames={pitchFrames} currentVisit={currentVisit} mode={traceMode} through={traceThrough} viewport={viewport} /> : null}
      {onNote && <NotationButtons sounding={sounding} notes={notes} voice={display.focus} results={results}
        onNote={hit => {
          select(feedback && results.has(hit.key) ? { note: hit, attempt: attemptReset, voice: voice.id, visit: currentVisit } : undefined);
          onNote(scope === 'part' && !partView ? { ...hit, voice: voice.voice } : hit);
        }} />}
      {timingLabels.length > 0 && <div className="rhythm-score-marks" aria-hidden="true">
        {timingLabels.map(({ key, position, text }) => <span key={key} data-mark={key}
          style={{ left: position.x, top: position.y, width: position.w, height: position.h }}>{text}</span>)}
      </div>}
      {labels.length > 0 && <div className="challenge-pitch-labels" aria-hidden="true">
        {labels.map(({ key, position, status, text }) => <span key={key} data-status={status}
          style={{ left: position.x, top: position.y, width: position.w, height: position.h }}>{text}</span>)}
      </div>}
    </div>
    </div>
    {selected && detail ? <output className="challenge-note-detail">
      <b>{t('sight.currentTarget', { pitch: pitchName(selected.note.midi) })}</b>
      {!detail.unrecorded && detail.sung != null && <span>{t('sight.currentPitch', { pitch: pitchName(Math.round(detail.sung)) })}</span>}
      <span>{detail.unrecorded ? t('reviewPlayback.unrecorded') : detail.cents === null || !detail.cents ? t(`sight.${detail.status}`)
        : t(detail.cents < 0 ? 'reviewPlayback.low' : 'reviewPlayback.high', { n: Math.abs(detail.cents) })}</span>
    </output> : reviewCursor !== undefined && !rhythm && <output className="challenge-note-detail">
      {issue && <>
        {issue.midi != null && <b>{t('sight.currentTarget', { pitch: pitchName(issue.midi) })}</b>}
        {issue.sung != null && <span>{t('sight.currentPitch', { pitch: pitchName(Math.round(issue.sung)) })}</span>}
        <span>{t(issue.cents ? issue.cents < 0 ? 'sight.flat' : 'sight.sharp' : `sight.${issue.status}`)}</span>
      </>}
    </output>}
    {manual && positioned && <button type="button" className="secondary-button challenge-resume-follow" onClick={() => {
      scrollIntent.restore();
      setPaused(undefined);
    }}>{t('resumeFollowing')}</button>}
  </div>;
}
