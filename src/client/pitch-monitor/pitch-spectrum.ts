import FFT from 'fft.js';
import { frequency } from '../sight-singing/pitch-feedback';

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

export type SpectrumRecording = { blob: Blob; length: number; rate: number };

export function createPitchSpectrum(rate: number, seconds: number) {
  const hop = Math.round(rate / columnsPerSecond);
  const columns = Math.ceil(seconds * rate / hop) + 2;
  const atlas = document.createElement('canvas');
  atlas.width = columns;
  atlas.height = rows;
  const texture = atlas.getContext('2d');
  const column = texture?.createImageData(1, rows);

  const fft = new FFT(windowSize);
  const transformed = new Float32Array(2 * windowSize);
  const input = new Float32Array(windowSize);
  const hann = Float32Array.from(input, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (windowSize - 1)));
  const bins = new Float32Array(halfWindow);
  const binAtRow = Float32Array.from({ length: rows }, (_, y) =>
    frequency(highestMidi - (y + .5) / rowsPerSemitone) * windowSize / rate);
  const ring = new Float32Array(windowSize + hop);
  let start = 0, end = 0;
  let desired = -1, completed = -1, written = -1;
  let recording: SpectrumRecording | undefined;
  let cancel: (() => void) | undefined;
  let reading = false, stopped = false;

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
      data[4 * y] = 62;
      data[4 * y + 1] = 117;
      data[4 * y + 2] = 145;
      data[4 * y + 3] = 225 * strength * strength;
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

  function update() {
    if (stopped || desired <= completed) return;
    const index = desired;
    completed = index;
    const begin = index * hop - halfWindow;
    if (!recording) {
      if (begin < Math.max(start, end - ring.length)) return;
      for (let i = 0; i < input.length; i++) input[i] = ring[(begin + i) % ring.length] * hann[i];
      write(index);
      return;
    }
    const first = Math.max(0, begin);
    const last = Math.min(recording.length, begin + windowSize);
    reading = true;
    // The existing take is a mono PCM16 WAV. Read only the part needed for this column.
    void recording.blob.slice(waveHeaderBytes + 2 * first, waveHeaderBytes + 2 * last).arrayBuffer().then(buffer => {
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

  function schedule(index: number) {
    if (index <= completed || stopped) return;
    desired = index;
    if (cancel || reading) return;
    // Each task takes the newest window. No catch-up queue competes with pitch.
    if (typeof window.requestIdleCallback === 'function') {
      const id = window.requestIdleCallback(deadline => {
        cancel = undefined;
        if (deadline.didTimeout || deadline.timeRemaining() >= 1) update();
      }, { timeout: idleTimeout });
      cancel = () => window.cancelIdleCallback(id);
    } else {
      const id = window.setTimeout(() => { cancel = undefined; update(); }, 0);
      cancel = () => window.clearTimeout(id);
    }
  }

  return {
    append(samples: Float32Array, from: number) {
      if (from !== end) start = from;
      end = from + samples.length;
      const offset = from % ring.length;
      const first = Math.min(samples.length, ring.length - offset);
      ring.set(samples.subarray(0, first), offset);
      ring.set(samples.subarray(first), 0);
      const index = Math.floor((end - halfWindow) / hop);
      if (index * hop - halfWindow >= start) schedule(index);
    },
    atPlayback(source: SpectrumRecording, time: number) {
      recording = source;
      schedule(Math.floor(time * rate / hop));
    },
    pause() {
      cancel?.();
      cancel = undefined;
    },
    dispose() {
      cancel?.();
      stopped = true;
    },
    draw(canvas: HTMLCanvasElement, right: number, center: number, span: number) {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const { width, height } = canvas;
      ctx.clearRect(0, 0, width, height);
      const left = (right - seconds) * rate / hop;
      const units = seconds * rate / hop;
      const row = (highestMidi - center - span / 2) * rowsPerSemitone;
      const first = Math.max(0, written - columns + 1, Math.ceil(left - .5));
      const last = Math.min(written, Math.floor(right * rate / hop));
      const length = last - first + 1;
      if (length <= 0) return;
      const slot = first % columns;
      const beforeWrap = Math.min(length, columns - slot);
      const columnWidth = width / units;
      const x = (first - .5 - left) * columnWidth;
      ctx.drawImage(atlas, slot, row, beforeWrap, span * rowsPerSemitone, x, 0, beforeWrap * columnWidth, height);
      if (length > beforeWrap) {
        ctx.drawImage(atlas, 0, row, length - beforeWrap, span * rowsPerSemitone,
          x + beforeWrap * columnWidth, 0, (length - beforeWrap) * columnWidth, height);
      }
    },
  };
}
export type PitchSpectrum = ReturnType<typeof createPitchSpectrum>;
