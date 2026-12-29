import { readSingleMusicXmlSource } from '@same-page/player/format';
import type { PDFDocumentProxy } from '../reader/pdf-document';
import { acquireRenderSlot, releaseRenderCanvas, sizeRenderCanvas } from '../reader/render-budget';
import { waitForForeground } from '../reader/foreground-deadline';
import { sha256Hex } from '../offline/offline-score-verification';
import { pdfMapCache } from './offline-musicxml';
import { detectSystems, matchSystem, readPrintLayout, type MeasureBox } from './pdf-geometry';
import type { PdfPlayback } from './pdf-playback';

async function scan(pdf: PDFDocumentProxy, pageNumber: number, staves: number, signal: AbortSignal) {
  await waitForForeground(signal);
  const page = await pdf.getPage(pageNumber);
  const release = await acquireRenderSlot(signal, 1000);
  const canvas = document.createElement('canvas');
  try {
    signal.throwIfAborted();
    const unit = page.getViewport({ scale: 1 });
    sizeRenderCanvas(canvas, 1200, (1200 * unit.height) / unit.width, 2300000);
    const viewport = page.getViewport({ scale: canvas.width / unit.width });
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('canvas_unavailable');
    const task = page.render({ canvas, canvasContext: context, viewport });
    const cancel = () => task.cancel();
    signal.addEventListener('abort', cancel, { once: true });
    try {
      await task.promise;
    } finally {
      signal.removeEventListener('abort', cancel);
    }
    signal.throwIfAborted();
    return detectSystems(context.getImageData(0, 0, canvas.width, canvas.height), staves);
  } finally {
    releaseRenderCanvas(canvas);
    release();
  }
}

export type PdfMap = (MeasureBox | null)[];
const memory = new WeakMap<PdfPlayback, PdfMap>();
function validCache(value: unknown, count: number, pages: number): value is PdfMap {
  return (
    Array.isArray(value) &&
    value.length === count &&
    value.every(
      (b) =>
        b === null ||
        (b &&
          Number.isInteger(b.page) &&
          b.page >= 1 &&
          b.page <= pages &&
          [b.left, b.top, b.right, b.bottom].every((n) => Number.isFinite(n) && n >= 0 && n <= 1) &&
          b.left < b.right &&
          b.top < b.bottom),
    )
  );
}

export async function mapPdf(input: PdfPlayback, pdf: PDFDocumentProxy, signal: AbortSignal) {
  const { source, bytes } = input;
  const linked = source.attachment.sourcePdfVersionId === source.score.currentVersion.id;
  if (!linked && source.attachment.sourcePdfVersionId) return null;
  const previous = memory.get(input);
  if (previous) return previous;
  const count = input.session.getSnapshot().sourceMeasureCount;
  if (!count) return null;
  const digest = await sha256Hex(bytes.slice().buffer);
  const stored = await pdfMapCache(source, digest, signal).catch(() => undefined);
  signal.throwIfAborted();
  if (validCache(stored, count, pdf.numPages)) {
    memory.set(input, stored);
    return stored;
  }
  const layout = readPrintLayout(readSingleMusicXmlSource(bytes));
  if (!layout) return null;
  const { pages, staves } = layout;
  const cover = pdf.numPages - pages.length;
  if (cover < 0 || cover > 1) return null;
  if (pages.flat(2).length !== count) return null;
  // Never remove a missing interior page or renumber after a failed row.
  if (cover && (await scan(pdf, 1, staves, signal)).length) return null;
  const boxes: PdfMap = [];
  let verified = 0;
  for (const [index, systems] of pages.entries()) {
    const page = index + 1 + cover;
    const found = await scan(pdf, page, staves, signal);
    if (found.length !== systems.length) return null;
    for (const [i, widths] of systems.entries()) {
      const row = matchSystem(found[i], widths, page);
      boxes.push(...(row ?? widths.map(() => null)));
      if (row && Math.max(...widths) > Math.min(...widths) * 1.08) verified++;
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  signal.throwIfAborted();
  if (verified < (linked ? 1 : 2) || boxes.filter(Boolean).length < count * 0.7) return null;
  memory.set(input, boxes);
  await pdfMapCache(source, digest, signal, boxes).catch(() => undefined);
  return boxes;
}
