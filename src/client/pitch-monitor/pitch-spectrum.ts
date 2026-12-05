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

export type SpectrumRecording = { blob: Blob; length: number; rate: number };

export function createPitchSpectrum(rate: number, seconds: number) {
  const hop = Math.round(rate / columnsPerSecond);
  const columns = Math.ceil(seconds * rate / hop) + 2;
  const atlas = document.createElement('canvas');
  atlas.width = columns;
  atlas.height = rows;
  const texture = atlas.getContext('2d');
  const column = texture?.createImageData(1, rows);
  const ids = new Int32Array(columns).fill(-1);

  const fft = new FFT(windowSize);
  const transformed = new Float32Array(2 * windowSize);
  const input = new Float32Array(windowSize);
  const hann = Float32Array.from(input, (_, i) => .5 - .5 * Math.cos(2 * Math.PI * i / (windowSize - 1)));
  const bins = new Uint8Array(halfWindow);
  const binAtRow = Float32Array.from({ length: rows }, (_, y) =>
    frequency(highestMidi - (y + .5) / rowsPerSemitone) * windowSize / rate);
  const ring = new Float32Array(windowSize + hop);
  let start = 0, end = 0;
  let desired = -1, completed = -1;
  let recording: SpectrumRecording | undefined;
  let cancel: (() => void) | undefined;
  let reading = false, stopped = false;

  function write(index: number) {
    if (!texture || !column) return;
    fft.realTransform(transformed, input);
    for (let bin = 0; bin < bins.length; bin++) {
      const power = transformed[2 * bin] ** 2 + transformed[2 * bin + 1] ** 2;
      // One-sided amplitude for a Hann window. Faint energy stays transparent.
      const db = 10 * Math.log10(power * (4 / windowSize) ** 2);
      bins[bin] = Math.round(225 * Math.max(0, Math.min(1, (db + 80) / 62)) ** 1.4);
    }
    const { data } = column;
    for (let y = 0; y < rows; y++) {
      const bin = binAtRow[y], floor = Math.floor(bin);
      const a = bins[floor] ?? 0, b = bins[floor + 1] ?? 0;
      data[4 * y] = 30;
      data[4 * y + 1] = 121;
      data[4 * y + 2] = 170;
      data[4 * y + 3] = a + (b - a) * (bin - floor);
    }
    const slot = index % columns;
    texture.putImageData(column, slot, 0);
    ids[slot] = index;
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
      const first = Math.max(0, Math.ceil(left - .5));
      const last = Math.floor(right * rate / hop);
      for (let index = first; index <= last;) {
        const slot = index % columns;
        if (ids[slot] !== index) { index++; continue; }
        let length = 1;
        while (index + length <= last && slot + length < columns && ids[slot + length] === index + length) length++;
        ctx.drawImage(atlas, slot, row, length, span * rowsPerSemitone,
          (index - .5 - left) * width / units, 0, length * width / units, height);
        index += length;
      }
    },
  };
}
export type PitchSpectrum = ReturnType<typeof createPitchSpectrum>;
