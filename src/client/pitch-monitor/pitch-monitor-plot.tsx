import { useEffectEvent, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import { formatCents, pitchName, type PitchFrame } from '../sight-singing/pitch-feedback';
import { pitchFramesConnect } from '../sight-singing/pitch-trace';
import { keyPitchClasses, pitchClass } from '../sight-singing/staff-pitch';
import { createPitchPlotViewport } from './pitch-plot-viewport';
import type { PitchSpectrum } from './pitch-spectrum';

const maxFramePixels = 2_000_000;

export function PitchMonitorNote({ midi }: { midi: number | null }) {
  if (midi === null) return null;
  const note = Math.round(midi);
  const cents = (midi - note) * 100;
  return <div className="pitch-monitor-note">
    <strong>{pitchName(note)}</strong><span>{formatCents(cents)} ¢</span>
    <div className="pitch-monitor-tuner" aria-hidden="true"><i style={{ left: `${50 + cents}%` }} /></div>
  </div>;
}

export function PitchMonitorPlot({ frames, right, seconds, center, semitones, label, signature, tonic,
  beatBpm, showPitchLine, spectrum, dark }: {
  frames: PitchFrame[]; right: number; seconds: number; center: number; semitones: number; label: string;
  signature: number; tonic: number; beatBpm?: number; showPitchLine: boolean; spectrum?: RefObject<PitchSpectrum | null>; dark: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const viewport = useMemo(() => createPitchPlotViewport(right, seconds, center, semitones), [right, seconds, center, semitones]);
  const scale = useMemo(() => keyPitchClasses(signature), [signature]);
  const notes = useMemo(() => {
    const first = Math.floor(viewport.top);
    return Array.from({ length: first - Math.ceil(viewport.bottom) + 1 }, (_, i) => first - i);
  }, [viewport.top, viewport.bottom]);

  const paint = useEffectEvent(() => {
    const surface = canvas.current;
    if (!surface) return;
    const { width, height } = surface.getBoundingClientRect();
    if (!width || !height) return;
    const ctx = surface.getContext('2d', { alpha: false });
    if (!ctx) return;
    // A full-size tablet frame can otherwise exceed the raster budget at DPR 2.
    const pixelBudgetRatio = Math.max(1, Math.sqrt(maxFramePixels / (width * height)));
    const ratio = Math.min(2, window.devicePixelRatio || 1, pixelBudgetRatio);
    const pixelWidth = Math.max(1, Math.round(width * ratio)), pixelHeight = Math.max(1, Math.round(height * ratio));
    if (surface.width !== pixelWidth) surface.width = pixelWidth;
    if (surface.height !== pixelHeight) surface.height = pixelHeight;
    ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);

    const styles = getComputedStyle(surface);
    const color = (name: string) => styles.getPropertyValue(`--pitch-monitor-${name}`).trim();
    const background = color('background');
    const x = (time: number) => viewport.x(time) * width;
    const y = (midi: number) => viewport.y(midi) * height;

    // Publish a complete plot in one surface, including the areas outside the
    // signal. The spectrum atlas contains only signal pixels in time/pitch units.
    ctx.globalAlpha = 1;
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, width, height);
    spectrum?.current?.paint(ctx, viewport, width, height, dark);

    ctx.lineCap = 'butt';
    if (beatBpm) {
      const interval = 60 / beatBpm;
      ctx.globalAlpha = 1;
      ctx.strokeStyle = color('beat-ink');
      ctx.lineWidth = 1;
      ctx.beginPath();
      const last = Math.floor(viewport.right / interval);
      for (let beat = Math.ceil(viewport.left / interval); beat <= last; beat++) {
        const column = x(beat * interval);
        ctx.moveTo(column, 0);
        ctx.lineTo(column, height);
      }
      ctx.stroke();
    }

    const chromaticOpacity = spectrum ? .08 : Number(color('chromatic-opacity'));
    const scaleOpacity = spectrum ? .22 : Number(color('scale-opacity'));
    ctx.strokeStyle = styles.color;
    for (const midi of notes) {
      const noteClass = pitchClass(midi);
      const root = noteClass === tonic;
      ctx.globalAlpha = root ? (spectrum ? .42 : .8) : scale.has(noteClass) ? scaleOpacity : chromaticOpacity;
      ctx.lineWidth = root && !spectrum ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(0, y(midi));
      ctx.lineTo(width, y(midi));
      ctx.stroke();
    }

    if (!showPitchLine) return;
    ctx.globalAlpha = 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let previous: PitchFrame | undefined;
    for (const frame of frames) {
      if (frame.midi === null) { previous = undefined; continue; }
      const column = x(frame.time), row = y(frame.midi);
      if (previous && pitchFramesConnect(previous, frame)) ctx.lineTo(column, row);
      else {
        ctx.moveTo(column, row);
        ctx.lineTo(column + .0003 * width, row);
      }
      previous = frame;
    }
    if (spectrum) {
      ctx.strokeStyle = background;
      ctx.lineWidth = 5;
      ctx.stroke();
    }
    ctx.strokeStyle = color('trace');
    ctx.lineWidth = spectrum ? 2.5 : 2;
    ctx.stroke();
  });

  useLayoutEffect(() => { paint(); });
  useLayoutEffect(() => {
    if (!canvas.current) return;
    const redraw = () => paint();
    const observer = new ResizeObserver(redraw);
    observer.observe(canvas.current);
    window.addEventListener('resize', redraw);
    window.addEventListener('pageshow', redraw);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', redraw);
      window.removeEventListener('pageshow', redraw);
    };
  }, []);

  return <div className="pitch-monitor-plot" role="img" aria-label={label}>
    <div className="pitch-monitor-axis" aria-hidden="true">
      {notes.filter(midi => scale.has(pitchClass(midi))).map(midi => <span key={midi}
        className={pitchClass(midi) === tonic ? 'pitch-monitor-tonic-label' : undefined}
        style={{ top: `${viewport.y(midi) * 100}%` }}>{pitchName(midi)}</span>)}
    </div>
    <div className="pitch-monitor-field">
      <canvas ref={canvas} className="pitch-monitor-frame" aria-hidden="true" />
    </div>
  </div>;
}
