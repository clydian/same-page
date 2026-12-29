import { useEffect, useState, useSyncExternalStore } from 'react';
import { Button } from 'react-aria-components';
import type { PDFDocumentProxy } from '../reader/pdf-document';
import type { PlaybackSource } from './playback-store';
import { pdfPlayback } from './pdf-playback';
import type { PdfMap } from './pdf-map';
import { useMessages } from '../../i18n';

const idle = () => () => {};
const empty = () => null;

export function usePdfFollow(source: PlaybackSource | null, pdf: PDFDocumentProxy | null, isFit: boolean) {
  const t = useMessages('practice');
  const opening = useSyncExternalStore(pdfPlayback.subscribe, pdfPlayback.getSnapshot);
  const input = source && pdf && opening?.source === source ? opening : null;
  const session = input?.session;
  const state = useSyncExternalStore(session?.subscribe ?? idle, session?.getSnapshot ?? empty);
  const [selection, select] = useState<typeof input>(null);
  const [result, setResult] = useState<{ input: NonNullable<typeof input>; boxes: PdfMap | null } | null>(null);
  const [confirmed, confirm] = useState<typeof input>(null);
  const enabled = !!input && input === selection && isFit && state?.status === 'ready';
  const boxes = input && result?.input === input ? result.boxes : undefined;
  const linked = !!source?.attachment.sourcePdfVersionId;
  const following = enabled && !!boxes && (linked || confirmed === input);

  if (selection && (selection !== input || !isFit)) select(null);
  if (result && result.input !== input) setResult(null);
  if (confirmed && confirmed !== input) confirm(null);
  useEffect(() => {
    if (!enabled || !input || !pdf || boxes !== undefined) return;
    const controller = new AbortController();
    const settle = (map: PdfMap | null) => {
      if (!controller.signal.aborted) setResult({ input, boxes: map });
    };
    void import('./pdf-map')
      .then((module) => module.mapPdf(input, pdf, controller.signal))
      .then(settle, () => settle(null));
    return () => controller.abort();
  }, [input, enabled, pdf, boxes]);

  const index = state?.measures[state.measure]?.sourceIndex;
  const box = following && index !== undefined ? boxes[index] : null;
  const pause = () => {
    select(null);
    if (boxes === null) setResult(null);
  };
  const label = !enabled
    ? t('pdfFollow')
    : boxes === undefined
      ? t('pdfChecking')
      : !boxes
        ? t('pdfUnavailable')
        : !following
          ? t('pdfConfirm')
          : box
            ? t('pdfStop')
            : `${t('pdfGap')} · ${t('pdfStop')}`;
  const control = input && state?.status === 'ready' && isFit && (
    <Button
      className="pdf-follow"
      aria-pressed={following}
      onPress={() => {
        if (!enabled) select(input);
        else if (boxes && !following) confirm(input);
        else pause();
      }}
    >
      <span aria-live="polite">{label}</span>
    </Button>
  );
  const seek = following
    ? (page: number, x: number, y: number) => {
        const target = boxes.findIndex(
          (b) => b?.page === page && x > b.left && x < b.right && y > b.top && y < b.bottom,
        );
        if (target >= 0) session?.seekSource?.(target);
      }
    : undefined;
  return { control, box, pause, seek };
}
