import FFT from 'fft.js';
import { livePitchChunkSize } from '../sight-singing/live-pitch';
import { frequency } from '../sight-singing/pitch-feedback';
import type { PitchPlotViewport } from './pitch-plot-viewport';

const windowSize = 2048;
const halfWindow = windowSize / 2;
const columnsPerSecond = 25;
const idleTimeout = 1_000 / columnsPerSecond;
const highestMidi = 132;
const rowsPerSemitone = 4;
const rows = highestMidi * rowsPerSemitone;
const waveHeaderBytes = 44;
const silentDb = -100;
const displayFloorDb = -62;
const displayPeakDb = -18;
const peakAlpha = 225;

const lightStops = [[175, 190, 221], [122, 132, 179], [107, 94, 151], [136, 69, 108], [118, 42, 59]];
const darkStops = [[34, 53, 89], [52, 71, 130], [86, 81, 159], [171, 92, 135], [236, 166, 95]];

function spectrumPalette(stops: number[][]) {
  const table = new Uint8ClampedArray(3 * (peakAlpha + 1));
  for (let alpha = 0; alpha <= peakAlpha; alpha++) {
    const position = Math.sqrt(alpha / peakAlpha) * (stops.length - 1);
    const stop = Math.min(stops.length - 2, Math.floor(position));
    for (let channel = 0; channel < 3; channel++) {
      const from = stops[stop][channel], to = stops[stop + 1][channel];
      table[3 * alpha + channel] = from + (to - from) * (position - stop);
    }
  }
  return table;
}

export type SpectrumRecording = { blob: Blob; length: number; rate: number };

export function createPitchSpectrum(rate: number, seconds: number) {
  const hop = Math.round(rate / columnsPerSecond);
  const columns = Math.ceil(seconds * rate / hop) + 2;
  const atlas = document.createElement('canvas');
  atlas.width = columns;
  atlas.height = rows;
  const texture = atlas.getContext('2d');
  const column = texture?.createImageData(1, rows);
  const lightPalette = spectrumPalette(lightStops), darkPalette = spectrumPalette(darkStops);
  let palette = lightPalette;

  const fft = new FFT(windowSize);
  const transformed = new Float32Array(2 * windowSize);
  const input = new Float32Array(windowSize);
  const hann = Float32Array.from(input, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (windowSize - 1)));
  const bins = new Float32Array(halfWindow);
  const binAtRow = Float32Array.from({ length: rows }, (_, y) =>
    frequency(highestMidi - (y + .5) / rowsPerSemitone) * windowSize / rate);
  const ring = new Float32Array(windowSize + livePitchChunkSize);
  let start = 0, end = 0;
  let desired = -1, completed = -1, written = -1;
  let recording: SpectrumRecording | undefined;
  let cancel: (() => void) | undefined;
  let reading = false, stopped = false;

  function paintColor(data: Uint8ClampedArray, offset: number) {
    const color = 3 * data[offset + 3];
    data[offset] = palette[color];
    data[offset + 1] = palette[color + 1];
    data[offset + 2] = palette[color + 2];
  }

  function write(index: number) {
    if (!texture || !column) return;
    fft.realTransform(transformed, input);
    for (let bin = 0; bin < bins.length; bin++) {
      const power = transformed[2 * bin] ** 2 + transformed[2 * bin + 1] ** 2;
      // One-sided amplitude for a Hann window, with finite values for silent bins.
      bins[bin] = 10 * Math.log10(Math.max(1e-10, power * (4 / windowSize) ** 2));
    }
    const { data } = column;
    for (let y = 0; y < rows; y++) {
      const bin = binAtRow[y], floor = Math.floor(bin);
      const a = bins[floor] ?? silentDb, b = bins[floor + 1] ?? silentDb;
      // Resample levels onto the pitch axis before applying the display curve.
      const db = a + (b - a) * (bin - floor);
      const strength = Math.max(0, Math.min(1, (db - displayFloorDb) / (displayPeakDb - displayFloorDb)));
      data[4 * y + 3] = peakAlpha * strength * strength;
      paintColor(data, 4 * y);
    }
    const slot = index % columns;
    // Erase skipped time in the ring so even sparse history can be drawn in two blits.
    const skipped = Math.min(columns, index - written - 1);
    if (skipped > 0) {
      const afterLast = (index - skipped) % columns;
      const beforeWrap = Math.min(skipped, columns - afterLast);
      texture.clearRect(afterLast, 0, beforeWrap, rows);
      if (beforeWrap < skipped) texture.clearRect(0, 0, skipped - beforeWrap, rows);
    }
    texture.putImageData(column, slot, 0);
    written = index;
  }

  function updatePlayback() {
    const source = recording;
    if (!source || stopped || desired <= completed) return;
    const index = desired;
    completed = index;
    const begin = index * hop - halfWindow;
    const first = Math.max(0, begin);
    const last = Math.min(source.length, begin + windowSize);
    reading = true;
    // The existing take is a mono PCM16 WAV. Read only the part needed for this column.
    void source.blob.slice(waveHeaderBytes + 2 * first, waveHeaderBytes + 2 * last).arrayBuffer().then(buffer => {
      if (stopped || desired !== index) return;
      const view = new DataView(buffer);
      input.fill(0);
      for (let i = 0; i < view.byteLength / 2; i++) {
        const offset = i + first - begin;
        input[offset] = view.getInt16(2 * i, true) / 32768 * hann[offset];
      }
      write(index);
    }).catch(() => { /* The next playback position can still provide a column. */ }).finally(() => { reading = false; });
  }

  function schedulePlayback(index: number) {
    if (index <= completed || stopped) return;
    desired = index;
    if (cancel || reading) return;
    // Playback can read directly from the current position in the WAV.
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(deadline => {
        cancel = undefined;
        if (deadline.didTimeout || deadline.timeRemaining() >= 1) updatePlayback();
      }, { timeout: idleTimeout });
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(() => { cancel = undefined; updatePlayback(); }, 0);
      cancel = () => window.clearTimeout(id);
    }
  }

  return {
    append(samples: Float32Array, from: number) {
      if (!texture || stopped) return;
      if (from !== end) start = from;
      end = from + samples.length;
      const offset = from % ring.length;
      const first = Math.min(samples.length, ring.length - offset);
      ring.set(samples.subarray(0, first), offset);
      ring.set(samples.subarray(first), 0);
      // Write each complete live window while its samples are still in the ring.
      // An idle callback can run after newer audio has already overwritten them.
      const firstSample = Math.max(start, end - ring.length);
      const firstWindow = Math.max(written + 1, Math.ceil((firstSample + halfWindow) / hop));
      const lastWindow = Math.floor((end - halfWindow) / hop);
      for (let index = firstWindow; index <= lastWindow; index++) {
        const begin = index * hop - halfWindow;
        for (let i = 0; i < input.length; i++) input[i] = ring[(begin + i) % ring.length] * hann[i];
        write(index);
      }
    },
    atPlayback(source: SpectrumRecording, time: number) {
      recording = source;
      schedulePlayback(Math.floor(time * rate / hop));
    },
    dispose() {
      cancel?.();
      stopped = true;
    },
    paint(ctx: CanvasRenderingContext2D, viewport: PitchPlotViewport, width: number, height: number, dark: boolean) {
      if (!texture) return;
      const nextPalette = dark ? darkPalette : lightPalette;
      if (palette !== nextPalette) {
        palette = nextPalette;
        if (written >= 0) {
          // Alpha retains intensity, so a theme change can recolor the existing history.
          const pixels = texture.getImageData(0, 0, columns, rows);
          for (let offset = 0; offset < pixels.data.length; offset += 4) paintColor(pixels.data, offset);
          texture.putImageData(pixels, 0, 0);
        }
      }
      const left = viewport.left * rate / hop;
      const units = viewport.seconds * rate / hop;
      const row = (highestMidi - viewport.top) * rowsPerSemitone;
      const rowCount = viewport.semitones * rowsPerSemitone;
      const first = Math.max(0, written - columns + 1, Math.ceil(left - .5));
      const last = Math.min(written, Math.floor(viewport.right * rate / hop));
      const length = last - first + 1;
      if (length <= 0) return;
      const slot = first % columns;
      const beforeWrap = Math.min(length, columns - slot);
      const columnWidth = width / units;
      const x = viewport.x((first - .5) * hop / rate) * width;
      ctx.drawImage(atlas, slot, row, beforeWrap, rowCount, x, 0, beforeWrap * columnWidth, height);
      if (length > beforeWrap) {
        ctx.drawImage(atlas, 0, row, length - beforeWrap, rowCount,
          x + beforeWrap * columnWidth, 0, (length - beforeWrap) * columnWidth, height);
      }
    },
  };
}
export type PitchSpectrum = ReturnType<typeof createPitchSpectrum>;
